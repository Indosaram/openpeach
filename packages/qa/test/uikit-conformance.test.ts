import { afterAll, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  DEFAULT_CONFORMANCE_MAX_DIFF_PERCENT,
  DEFAULT_CONFORMANCE_THRESHOLD,
  gradeConformanceSuite,
  loadConformanceManifest,
  loadConformanceProvenance,
  runUIKitConformanceSuite,
  verifyConformanceFixtures,
} from '../src/conformance';
import { compareRgbaBuffers } from '../src/pixel-diff';
import { decodePngToRgba } from '../src/simctl-oracle';

const REPO_ROOT = resolve(import.meta.dir, '../../..');
const UIKIT_SUITE_DIR = resolve(REPO_ROOT, 'benchmarks/conformance/uikit');
const UIKIT_APP_SOURCES_DIR = resolve(UIKIT_SUITE_DIR, 'UIKitConformanceApp/Sources');

function detectSwiftWasmSdkAvailable(): boolean {
  if (process.env.OPENPEACH_SIMULATE_MISSING_SWIFTWASM === '1') {
    return false;
  }
  const swiftlySwift = join(process.env.HOME ?? '', '.swiftly/bin/swift');
  const swiftBin = existsSync(swiftlySwift) ? swiftlySwift : 'swift';
  const proc = Bun.spawnSync([swiftBin, 'sdk', 'list'], {
    stdout: 'pipe',
    stderr: 'pipe',
  });
  if (proc.exitCode !== 0) return false;
  const output = new TextDecoder().decode(proc.stdout);
  return /wasm/i.test(output);
}

const hasSwiftWasmSdk = detectSwiftWasmSdkAvailable();
const requireConformancePrereq =
  process.env.CI === 'true' ||
  process.env.OPENPEACH_REQUIRE_CONFORMANCE === '1' ||
  process.env.OPENPEACH_REQUIRE_EXTERNAL_APPS === '1';
const skipUIKitE2E = !requireConformancePrereq && !hasSwiftWasmSdk;

if (skipUIKitE2E) {
  console.warn(
    '[uikit-conformance] SKIPPING UIKit end-to-end SwiftWasm conformance test because no SwiftWasm SDK was detected via `swift sdk list`. ' +
      'Set CI=true or OPENPEACH_REQUIRE_CONFORMANCE=1 to fail instead of skipping.'
  );
}

const EXPECTED_SCREEN_IDS = [
  '01-labels-linebreak',
  '02-image-contentmodes',
  '03-scrollview-rest',
  '04-scrollview-scrolled',
  '05-corners-continuous',
  '06-shadows-clipping',
  '07-light-mode',
  '08-dark-mode',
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

describe('UIKit Conformance Fixtures & Provenance', () => {
  test('manifest.json defines all 8 required UIKit conformance screens with threshold 12 and <1% bar', async () => {
    const manifest = await loadConformanceManifest(UIKIT_SUITE_DIR);

    expect(manifest.schemaVersion).toBe(1);
    expect(manifest.suiteId).toBe('uikit-conformance');
    expect(manifest.framework).toBe('uikit');
    expect(manifest.device.deviceType).toBe('com.apple.CoreSimulator.SimDeviceType.iPhone-17-Pro');
    expect(manifest.device.runtime).toContain('iOS 27.2');
    expect(manifest.device.width).toBe(1206);
    expect(manifest.device.height).toBe(2622);
    expect(manifest.device.scale).toBe(3);
    expect(manifest.grading.threshold).toBe(DEFAULT_CONFORMANCE_THRESHOLD);
    expect(manifest.grading.maxDiffPercent).toBe(DEFAULT_CONFORMANCE_MAX_DIFF_PERCENT);

    const ids = manifest.screens.map((s) => s.id);
    expect(ids).toEqual([...EXPECTED_SCREEN_IDS]);
  });

  test('provenance.json records temporary iOS 27.2 simulator XCUITest capture and cleanup', async () => {
    const provenance = await loadConformanceProvenance(UIKIT_SUITE_DIR);

    expect(provenance.schemaVersion).toBe(1);
    expect(provenance.suiteId).toBe('uikit-conformance');
    expect(provenance.source.noPlatformConditionals).toBe(true);
    expect(provenance.source.screenCount).toBe(8);
    expect(provenance.capture.simulator.runtime).toContain('iOS 27.2');
    expect(provenance.capture.simulator.temporary).toBe(true);
    expect(provenance.capture.simulator.deletedAfterCapture).toBe(true);
    expect(provenance.capture.method).toContain('XCUIScreen.main.screenshot()');
    expect(provenance.captures.map((c) => c.id)).toEqual([...EXPECTED_SCREEN_IDS]);
  });

  test('verifyConformanceFixtures validates PNG integrity, SHA-256, and 1206x2622 dimensions for all 8 captures', async () => {
    const verification = await verifyConformanceFixtures(UIKIT_SUITE_DIR);

    expect(verification.errors).toEqual([]);
    expect(verification.ok).toBe(true);
    expect(verification.screens.length).toBe(8);

    for (const screen of verification.screens) {
      expect(screen.ok).toBe(true);
      expect(screen.errors).toEqual([]);
      expect(screen.width).toBe(1206);
      expect(screen.height).toBe(2622);
      expect(screen.bytes).toBeGreaterThan(10_000);
      expect(screen.sha256).toMatch(/^[a-f0-9]{64}$/);
    }
  });

  test('UIKitConformanceApp Swift sources contain zero #if platform conditionals', async () => {
    const swiftFiles = collectSwiftFiles(UIKIT_APP_SOURCES_DIR);
    expect(swiftFiles.length).toBeGreaterThanOrEqual(8);

    for (const filePath of swiftFiles) {
      const text = await Bun.file(filePath).text();
      expect(text).not.toMatch(/^\s*#if\b/m);
    }
  });

  test('paired state fixtures (scroll rest vs scrolled, light vs dark) are visually distinct', async () => {
    const loadRgba = async (screenId: string) => {
      const pngPath = resolve(UIKIT_SUITE_DIR, 'captures', `${screenId}.png`);
      return decodePngToRgba(new Uint8Array(await Bun.file(pngPath).arrayBuffer()));
    };

    const [scrollRest, scrollScrolled, lightMode, darkMode] = await Promise.all([
      loadRgba('03-scrollview-rest'),
      loadRgba('04-scrollview-scrolled'),
      loadRgba('07-light-mode'),
      loadRgba('08-dark-mode'),
    ]);

    const scrollDiff = compareRgbaBuffers(
      scrollScrolled.rgba,
      scrollRest.rgba,
      scrollRest.width,
      scrollRest.height,
      { threshold: DEFAULT_CONFORMANCE_THRESHOLD, maxDiffPercent: 1.0 }
    );
    expect(scrollDiff.diffPercent).toBeGreaterThan(5.0);

    const themeDiff = compareRgbaBuffers(
      darkMode.rgba,
      lightMode.rgba,
      lightMode.width,
      lightMode.height,
      { threshold: DEFAULT_CONFORMANCE_THRESHOLD, maxDiffPercent: 1.0 }
    );
    expect(themeDiff.diffPercent).toBeGreaterThan(50.0);
  });
});

describe('Conformance Grader (packages/qa/src/conformance.ts)', () => {
  test('self-grading all 8 baselines passes with 0% diff and writes summary JSON', async () => {
    const outDir = makeTempDir('uikit-conformance-pass-');
    const summaryOutPath = join(outDir, 'summary.json');

    const actuals: Record<string, string> = {};
    for (const id of EXPECTED_SCREEN_IDS) {
      actuals[id] = resolve(UIKIT_SUITE_DIR, 'captures', `${id}.png`);
    }

    const summary = await gradeConformanceSuite({
      suiteDir: UIKIT_SUITE_DIR,
      actuals,
      summaryOutPath,
    });

    expect(summary.allPassed).toBe(true);
    expect(summary.totalScreens).toBe(8);
    expect(summary.passedScreens).toBe(8);
    expect(summary.failedScreens).toBe(0);
    expect(summary.missingScreens).toBe(0);
    expect(summary.threshold).toBe(12);
    expect(summary.maxDiffPercent).toBe(1.0);
    expect(summary.averageDiffPercent).toBe(0);
    expect(summary.maxObservedDiffPercent).toBe(0);

    const written = await Bun.file(summaryOutPath).json();
    expect(written.suiteId).toBe('uikit-conformance');
    expect(written.allPassed).toBe(true);
    expect(written.results.length).toBe(8);
  });

  test('respects threshold 12 tolerance and flags >1% regressions with diff heatmap PNG', async () => {
    const outDir = makeTempDir('uikit-conformance-diff-');
    const heatmapDir = join(outDir, 'heatmaps');

    const basePngPath = resolve(UIKIT_SUITE_DIR, 'captures/01-labels-linebreak.png');
    const base = await decodePngToRgba(new Uint8Array(await Bun.file(basePngPath).arrayBuffer()));

    // Within threshold (delta = 10 <= 12) should still pass with 0% diff
    const withinThresholdRgba = new Uint8Array(base.rgba);
    for (let i = 0; i < withinThresholdRgba.length; i += 4) {
      const r = withinThresholdRgba[i]!;
      withinThresholdRgba[i] = r <= 245 ? r + 10 : r - 10;
    }

    const passSummary = await gradeConformanceSuite({
      suiteDir: UIKIT_SUITE_DIR,
      screenIds: ['01-labels-linebreak'],
      actuals: {
        '01-labels-linebreak': {
          screenId: '01-labels-linebreak',
          actualRgba: withinThresholdRgba,
          width: base.width,
          height: base.height,
        },
      },
    });
    expect(passSummary.allPassed).toBe(true);
    expect(passSummary.results[0]!.diffPixels).toBe(0);

    // Mutate 2% of pixels by > 12 to exceed the <1% bar
    const regressedRgba = new Uint8Array(base.rgba);
    const pixelsToMutate = Math.ceil(base.width * base.height * 0.02);
    for (let p = 0; p < pixelsToMutate; p++) {
      const offset = p * 4;
      const r = regressedRgba[offset]!;
      regressedRgba[offset] = r < 128 ? r + 100 : r - 100;
    }

    const failSummary = await gradeConformanceSuite({
      suiteDir: UIKIT_SUITE_DIR,
      screenIds: ['01-labels-linebreak', '02-image-contentmodes'],
      actuals: {
        '01-labels-linebreak': {
          screenId: '01-labels-linebreak',
          actualRgba: regressedRgba,
          width: base.width,
          height: base.height,
        },
        // Intentionally omit 02-image-contentmodes to verify missing_actual reporting
      },
      diffHeatmapDir: heatmapDir,
    });

    expect(failSummary.allPassed).toBe(false);
    expect(failSummary.failedScreens).toBe(1);
    expect(failSummary.missingScreens).toBe(1);

    const screen1 = failSummary.results[0]!;
    expect(screen1.status).toBe('failed');
    expect(screen1.passed).toBe(false);
    expect(screen1.diffPercent).toBeGreaterThanOrEqual(1.9);
    expect(screen1.diffHeatmapOutPath).toBeDefined();

    const heatmapFile = Bun.file(screen1.diffHeatmapOutPath!);
    expect(await heatmapFile.exists()).toBe(true);
    const decodedHeatmap = await decodePngToRgba(new Uint8Array(await heatmapFile.arrayBuffer()));
    expect(decodedHeatmap.width).toBe(1206);
    expect(decodedHeatmap.height).toBe(2622);

    const screen2 = failSummary.results[1]!;
    expect(screen2.status).toBe('missing_actual');
    expect(screen2.passed).toBe(false);
  });
});

describe('UIKit End-to-End SwiftWasm -> SceneCommit -> Skia Conformance', () => {
  test.skipIf(skipUIKitE2E)(
    'renders all 8 unmodified UIKitConformanceApp screens through OpenPeachSDK SwiftWasm and grades < 1.0% diff against iOS 27.2 captures',
    async () => {
      if (!hasSwiftWasmSdk) {
        throw new Error(
          'Missing required prerequisite: SwiftWasm SDK not found via `swift sdk list`. ' +
            'Install swiftly + swift-6.4.3-RELEASE_wasm before running UIKit conformance.'
        );
      }
      const evidenceDir = resolve(REPO_ROOT, '.omo/evidence/conformance');
      const summary = await runUIKitConformanceSuite({
        suiteDir: UIKIT_SUITE_DIR,
        evidenceDir,
      });

      expect(summary.suiteId).toBe('uikit-conformance');
      expect(summary.totalScreens).toBe(8);
      expect(summary.missingScreens).toBe(0);
      expect(summary.threshold).toBe(DEFAULT_CONFORMANCE_THRESHOLD);
      expect(summary.maxDiffPercent).toBe(DEFAULT_CONFORMANCE_MAX_DIFF_PERCENT);
      expect(summary.results.map((r) => r.screenId)).toEqual([...EXPECTED_SCREEN_IDS]);

      for (const result of summary.results) {
        expect(result.status).toBe('passed');
        expect(result.passed).toBe(true);
        expect(result.width).toBe(1206);
        expect(result.height).toBe(2622);
        expect(result.diffPercent).toBeLessThan(1.0);
        expect(result.actualPngPath).toBeDefined();
        expect(await Bun.file(result.actualPngPath!).exists()).toBe(true);
        expect(result.diffHeatmapOutPath).toBeDefined();
        expect(await Bun.file(result.diffHeatmapOutPath!).exists()).toBe(true);
      }

      expect(summary.passedScreens).toBe(8);
      expect(summary.failedScreens).toBe(0);
      expect(summary.allPassed).toBe(true);
      expect(summary.maxObservedDiffPercent).toBeLessThan(1.0);
      expect(await Bun.file(resolve(evidenceDir, 'uikit-summary.json')).exists()).toBe(true);
    },
    300_000
  );
});

