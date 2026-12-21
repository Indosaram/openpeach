import { afterAll, describe, expect, test } from 'bun:test';
import {
  captureSimulatorScreenshot,
  clearStatusBarOverride,
  decodePngToRgba,
  discoverSimulator,
  gradeAgainstSimulator,
  runMultiScreenOracle,
  setStatusBarOverride,
  type CapturedScreenshot,
  type SimDevice,
} from '../src/index';
import { isNativeLoaded } from '../../core/src/index';

const EVIDENCE_DIR =
  '/Users/indo/code/project/openpeach/.omo/ulw-loop/openpeach-peach-parity-20261215-2108/evidence';
const EXPECTED_PNG_PATH = `${EVIDENCE_DIR}/m2-sim-expected.png`;
const ACTUAL_PNG_PATH = `${EVIDENCE_DIR}/m2-sim-actual.png`;
const DIFF_HEATMAP_PATH = `${EVIDENCE_DIR}/m2-diff-heatmap.png`;
const ORACLE_REPORT_PATH = `${EVIDENCE_DIR}/m2-oracle-report.json`;

const TMP_PREFIX = `/tmp/openpeach-m2-oracle-${Date.now()}`;
const tempPaths: string[] = [];

function registerTemp(name: string): string {
  const path = `${TMP_PREFIX}-${name}`;
  tempPaths.push(path);
  return path;
}

function perturbRgbaPatch(rgba: Uint8Array, pixelCount: number): Uint8Array {
  const mutated = new Uint8Array(rgba);
  const clampedCount = Math.min(pixelCount, Math.floor(mutated.length / 4));
  // Flip RGB channels cleanly on a contiguous block starting partway down the frame
  const startPixel = Math.floor((mutated.length / 4) * 0.25);
  for (let i = 0; i < clampedCount; i++) {
    const offset = (startPixel + i) * 4;
    mutated[offset] = (mutated[offset]! + 128) & 0xff;
    mutated[offset + 1] = (mutated[offset + 1]! + 96) & 0xff;
    mutated[offset + 2] = (mutated[offset + 2]! + 160) & 0xff;
    mutated[offset + 3] = 255;
  }
  return mutated;
}

const hasNativeEngine = isNativeLoaded();

describe('simctl-oracle (Real Xcode iOS Simulator Oracle Harness)', () => {
  let sim: SimDevice;
  let expectedShot: CapturedScreenshot;
  let actualShot: CapturedScreenshot;

  afterAll(() => {
    if (sim) {
      try {
        clearStatusBarOverride(sim.udid);
      } catch {
        // Ignore cleanup errors if simulator state changed
      }
    }
    if (tempPaths.length > 0) {
      Bun.spawnSync(['rm', '-f', ...tempPaths], { stdout: 'pipe', stderr: 'pipe' });
    }
  });

  test('discovers live booted CW-iPhone17 simulator and captures 1206x2622 RGBA8888 screenshots', async () => {
    sim = discoverSimulator();
    expect(sim.state).toBe('Booted');
    expect(sim.name).toBe('CW-iPhone17');
    expect(sim.udid).toBe('95557924-DA41-46D2-B839-57EAE7E9F19F');

    setStatusBarOverride(sim.udid, {
      time: '9:41',
      batteryLevel: 100,
      wifiBars: 3,
      cellularBars: 4,
    });

    expectedShot = await captureSimulatorScreenshot(sim.udid, EXPECTED_PNG_PATH);
    actualShot = await captureSimulatorScreenshot(sim.udid, ACTUAL_PNG_PATH);

    expect(expectedShot.width).toBe(1206);
    expect(expectedShot.height).toBe(2622);
    expect(expectedShot.rgba.length).toBe(12_648_528);
    expect(actualShot.width).toBe(1206);
    expect(actualShot.height).toBe(2622);
    expect(actualShot.rgba.length).toBe(12_648_528);

    // Valid PNG magic header: 89 50 4E 47 0D 0A 1A 0A
    expect(Array.from(expectedShot.png.slice(0, 8))).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    expect(Array.from(actualShot.png.slice(0, 8))).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
  }, 30_000);

  test.skipIf(!hasNativeEngine)('exact 1:1 comparison of two live simulator captures passes < 1.0% using native C++ FFI', async () => {
    const liveHeatmapPath = registerTemp('live-self-heatmap.png');
    const report = await gradeAgainstSimulator({
      screenName: 'live-sim-self-match',
      expectedPngPath: EXPECTED_PNG_PATH,
      actualPngPath: ACTUAL_PNG_PATH,
      diffHeatmapOutPath: liveHeatmapPath,
      ignoreTopPx: 160,
    });

    expect(report.width).toBe(1206);
    expect(report.height).toBe(2622);
    expect(report.totalPixels).toBe(1206 * 2622);
    expect(report.usedNative).toBe(true);
    expect(report.diffPercent).toBeLessThan(1.0);
    expect(report.passed).toBe(true);
  }, 30_000);

  test.skipIf(!hasNativeEngine)('synthetic 0.25% perturbation passes (< 1.0%) and writes valid diff heatmap PNG + JSON report', async () => {
    const totalPixels = expectedShot.width * expectedShot.height;
    const targetDiffPixels = Math.round(totalPixels * 0.0025); // 0.25%
    const perturbedRgba = perturbRgbaPatch(expectedShot.rgba, targetDiffPixels);

    const report = await gradeAgainstSimulator({
      screenName: 'sim-0.25pct-perturbation',
      expectedPngPath: EXPECTED_PNG_PATH,
      actualRgba: perturbedRgba,
      width: expectedShot.width,
      height: expectedShot.height,
      diffHeatmapOutPath: DIFF_HEATMAP_PATH,
      reportOutPath: ORACLE_REPORT_PATH,
    });

    expect(report.usedNative).toBe(true);
    expect(report.diffPixels).toBe(targetDiffPixels);
    expect(report.diffPercent).toBeCloseTo(0.25, 2);
    expect(report.passed).toBe(true);

    // Verify heatmap PNG signature, dimensions, and canonical diff-colour (255,45,85) pixels
    const heatmapBytes = new Uint8Array(await Bun.file(DIFF_HEATMAP_PATH).arrayBuffer());
    expect(Array.from(heatmapBytes.slice(0, 8))).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);

    const decodedHeatmap = await decodePngToRgba(heatmapBytes);
    expect(decodedHeatmap.width).toBe(1206);
    expect(decodedHeatmap.height).toBe(2622);

    let diffColourPixels = 0;
    for (let i = 0; i < decodedHeatmap.rgba.length; i += 4) {
      if (
        decodedHeatmap.rgba[i] === 255 &&
        decodedHeatmap.rgba[i + 1] === 45 &&
        decodedHeatmap.rgba[i + 2] === 85 &&
        decodedHeatmap.rgba[i + 3] === 255
      ) {
        diffColourPixels += 1;
      }
    }
    expect(diffColourPixels).toBe(targetDiffPixels);

    // Verify JSON report on disk
    const reportJson = (await Bun.file(ORACLE_REPORT_PATH).json()) as typeof report;
    expect(reportJson.screenName).toBe('sim-0.25pct-perturbation');
    expect(reportJson.diffPixels).toBe(targetDiffPixels);
    expect(reportJson.passed).toBe(true);
    expect(reportJson.usedNative).toBe(true);
  }, 30_000);

  test.skipIf(!hasNativeEngine)('synthetic 2.5% perturbation fails (> 1.0% Peach bar) and runMultiScreenOracle aggregates results', async () => {
    const totalPixels = expectedShot.width * expectedShot.height;
    const failDiffPixels = Math.round(totalPixels * 0.025); // 2.5%
    const failingRgba = perturbRgbaPatch(expectedShot.rgba, failDiffPixels);
    const failHeatmapPath = registerTemp('fail-2.5pct-heatmap.png');

    const failReport = await gradeAgainstSimulator({
      screenName: 'sim-2.5pct-perturbation',
      expectedRgba: expectedShot.rgba,
      actualRgba: failingRgba,
      width: expectedShot.width,
      height: expectedShot.height,
      diffHeatmapOutPath: failHeatmapPath,
    });

    expect(failReport.usedNative).toBe(true);
    expect(failReport.diffPixels).toBe(failDiffPixels);
    expect(failReport.diffPercent).toBeCloseTo(2.5, 2);
    expect(failReport.passed).toBe(false);

    // Verify multi-screen aggregation + optional safe-area band masking
    const maskedHeatmapPath = registerTemp('masked-heatmap.png');
    const topBandMutated = new Uint8Array(expectedShot.rgba);
    // Mutate only the top 10 rows (status bar area)
    for (let i = 0; i < 10 * expectedShot.width * 4; i += 4) {
      topBandMutated[i] = (topBandMutated[i]! + 100) & 0xff;
    }

    const multi = await runMultiScreenOracle([
      {
        screenName: 'masked-top-band',
        expectedRgba: expectedShot.rgba,
        actualRgba: topBandMutated,
        width: expectedShot.width,
        height: expectedShot.height,
        ignoreTopPx: 10,
        diffHeatmapOutPath: maskedHeatmapPath,
      },
      {
        screenName: 'failing-screen',
        expectedRgba: expectedShot.rgba,
        actualRgba: failingRgba,
        width: expectedShot.width,
        height: expectedShot.height,
        diffHeatmapOutPath: failHeatmapPath,
      },
    ]);

    expect(multi.allPassed).toBe(false);
    expect(multi.results.length).toBe(2);
    expect(multi.results[0]!.diffPixels).toBe(0);
    expect(multi.results[0]!.passed).toBe(true);
    expect(multi.results[1]!.passed).toBe(false);
    expect(multi.maxObservedDiffPercent).toBeCloseTo(2.5, 2);
    expect(multi.averageDiffPercent).toBeCloseTo(1.25, 2);
  }, 30_000);
});

describe('gradeAgainstSimulator ignore bands', () => {
  test('diffPercent is computed over graded (unmasked) pixels only', async () => {
    const width = 100;
    const height = 1000;
    const expectedRgba = new Uint8Array(width * height * 4).fill(255);
    const actualRgba = new Uint8Array(expectedRgba);
    // 893 differing pixels inside the graded rows (1000 - 100 - 50 = 850 rows -> 85,000 px)
    for (let i = 0; i < 893; i++) actualRgba[(200 * width + i) * 4] = 0;
    // Differences inside the masked bands must not count
    for (let i = 0; i < 500; i++) actualRgba[i * 4] = 0;

    const report = await gradeAgainstSimulator({
      screenName: 'ignore-band-denominator',
      expectedRgba,
      actualRgba,
      width,
      height,
      ignoreTopPx: 100,
      ignoreBottomPx: 50,
      diffHeatmapOutPath: registerTemp('ignore-band-heatmap.png'),
    });

    expect(report.diffPixels).toBe(893);
    expect(report.totalPixels).toBe(100_000);
    expect(report.gradedPixels).toBe(85_000);
    expect(report.diffPercent).toBeCloseTo((893 / 85_000) * 100, 9);
    expect(report.passed).toBe(false);
  });
});
