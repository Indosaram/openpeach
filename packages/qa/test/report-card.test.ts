import { afterEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { encodeRgbaToPng } from '../src/simctl-oracle.ts';
import {
  computeReportCardGrade,
  generateReportCard,
  loadSavedIosResults,
  type AccessibilityTreeLike,
} from '../src/report-card.ts';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function createSolidRgba(
  width: number,
  height: number,
  r: number,
  g: number,
  b: number,
  a = 255
): Uint8Array {
  const buf = new Uint8Array(width * height * 4);
  for (let i = 0; i < buf.length; i += 4) {
    buf[i] = r;
    buf[i + 1] = g;
    buf[i + 2] = b;
    buf[i + 3] = a;
  }
  return buf;
}

function mutatePixels(
  buf: Uint8Array,
  count: number,
  r: number,
  g: number,
  b: number,
  a = 255
): void {
  for (let p = 0; p < count; p++) {
    const o = p * 4;
    buf[o] = r;
    buf[o + 1] = g;
    buf[o + 2] = b;
    buf[o + 3] = a;
  }
}

describe('computeReportCardGrade (Weighted Rubric)', () => {
  test('applies 40/40/20 weights when tests, pixels, and accessibility are present', () => {
    const iosTree: AccessibilityTreeLike = {
      type: 'View',
      children: [
        { type: 'Text', role: 'header', testID: 'title', label: 'Home' },
        { type: 'Button', role: 'button', testID: 'cta', label: 'Continue' },
      ],
    };
    const opTree: AccessibilityTreeLike = {
      type: 'View',
      children: [
        { type: 'Text', role: 'header', testID: 'title', label: 'Home' },
        { type: 'Button', role: 'button', testID: 'cta', label: 'Continue' },
      ],
    };

    const perfect = computeReportCardGrade({
      tests: [
        { name: 'login', iosPassed: true, openpeachPassed: true },
        { name: 'checkout', iosPassed: true, openpeachPassed: true },
      ],
      screenshots: [
        { name: 'home', diffPercent: 0.12 },
        { name: 'cart', diffPercent: 0.5 }, // <= 0.5% passes
      ],
      accessibilityPairs: [{ name: 'home', iosTree, openpeachTree: opTree }],
    });

    expect(perfect.grade).toBe('A+');
    expect(perfect.score).toBe(100);
    expect(perfect.passed).toBe(true);
    expect(perfect.categories.tests.effectiveWeight).toBe(40);
    expect(perfect.categories.pixels.effectiveWeight).toBe(40);
    expect(perfect.categories.accessibility.effectiveWeight).toBe(20);
    expect(perfect.accessibilityDeltas).toEqual([]);

    // One of two screenshots fails (> 0.5%) -> 40 + 20 + 20 = 80 -> B
    const partialPixels = computeReportCardGrade({
      tests: [{ name: 'login', iosPassed: true, openpeachPassed: true }],
      screenshots: [
        { name: 'home', diffPercent: 0.2 },
        { name: 'cart', diffPercent: 0.8 },
      ],
      accessibilityPairs: [{ name: 'home', iosTree, openpeachTree: opTree }],
    });
    expect(partialPixels.score).toBe(80);
    expect(partialPixels.grade).toBe('B');
    expect(partialPixels.passed).toBe(true);

    // Accessibility delta recorded when one label mismatches -> 50% a11y -> 40 + 40 + 10 = 90 -> A-
    const a11yMismatch = computeReportCardGrade({
      tests: [{ name: 'login', iosPassed: true, openpeachPassed: true }],
      screenshots: [{ name: 'home', diffPercent: 0.0 }],
      accessibilityPairs: [
        {
          name: 'home',
          iosTree,
          openpeachTree: {
            type: 'View',
            children: [
              { type: 'Text', role: 'header', testID: 'title', label: 'Home' },
              { type: 'Button', role: 'button', testID: 'cta', label: 'Next' },
            ],
          },
        },
      ],
    });
    expect(a11yMismatch.score).toBe(90);
    expect(a11yMismatch.grade).toBe('A-');
    expect(a11yMismatch.accessibilityDeltas.length).toBe(1);
    expect(a11yMismatch.accessibilityDeltas[0]?.kind).toBe('label-mismatch');
  });

  test('redistributes accessibility weight proportionally across Test (50) and Pixels (50) when a11y is absent', () => {
    const res = computeReportCardGrade({
      tests: [
        { name: 't1', iosPassed: true, openpeachPassed: true },
        { name: 't2', iosPassed: true, openpeachPassed: false },
      ],
      screenshots: [{ name: 'home', diffPercent: 0.1 }],
    });

    expect(res.categories.accessibility.available).toBe(false);
    expect(res.categories.accessibility.effectiveWeight).toBe(0);
    expect(res.categories.tests.effectiveWeight).toBe(50);
    expect(res.categories.pixels.effectiveWeight).toBe(50);
    // 50% of 50 (=25) + 100% of 50 (=50) = 75 -> C (below default pass threshold 80)
    expect(res.score).toBe(75);
    expect(res.grade).toBe('C');
    expect(res.passed).toBe(false);
  });

  test('flags appearance mismatch (light vs dark) with grade: null and reason: appearance-mismatch', () => {
    const res = computeReportCardGrade({
      tests: [{ name: 'smoke', iosPassed: true, openpeachPassed: true }],
      screenshots: [{ name: 'home', diffPercent: 92.4 }],
      appearance: { ios: 'light', openpeach: 'dark' },
    });

    expect(res.grade).toBeNull();
    expect(res.score).toBeNull();
    expect(res.passed).toBe(false);
    expect(res.reason).toBe('appearance-mismatch');
  });
});

describe('loadSavedIosResults & generateReportCard (Real PNG Pixel Diff + HTML/JSON)', () => {
  test('loads saved Detox artifacts (Jest JSON + nested PNGs) and Maestro JUnit XML dirs', async () => {
    // 1. Detox artifacts fixture
    const detoxDir = makeTempDir('ios-detox-artifacts-');
    const nestedDir = path.join(detoxDir, 'ios.sim.debug', 'Login_Flow');
    fs.mkdirSync(nestedDir, { recursive: true });
    const png1 = await encodeRgbaToPng(createSolidRgba(40, 40, 240, 240, 245), 40, 40);
    fs.writeFileSync(path.join(nestedDir, 'home.png'), png1);
    fs.writeFileSync(
      path.join(detoxDir, 'jest-results.json'),
      JSON.stringify({
        success: true,
        testResults: [
          {
            startTime: 1000,
            endTime: 6000,
            assertionResults: [
              { fullName: 'Login Flow launches home', status: 'passed', duration: 4800 },
            ],
          },
        ],
      })
    );
    fs.writeFileSync(
      path.join(detoxDir, 'metadata.json'),
      JSON.stringify({ appearance: 'light', durationMs: 5000 })
    );

    const loadedDetox = await loadSavedIosResults(detoxDir);
    expect(loadedDetox.format).toBe('detox');
    expect(loadedDetox.appearance).toBe('light');
    expect(loadedDetox.durationMs).toBe(5000);
    expect(loadedDetox.tests.length).toBe(1);
    expect(loadedDetox.tests[0]?.passed).toBe(true);
    expect(loadedDetox.screenshots.length).toBe(1);
    expect(loadedDetox.screenshots[0]?.name).toBe('home');

    // 2. Maestro output fixture with JUnit XML
    const maestroDir = makeTempDir('ios-maestro-results-');
    fs.writeFileSync(path.join(maestroDir, 'checkout.png'), png1);
    fs.writeFileSync(
      path.join(maestroDir, 'report.xml'),
      `<?xml version="1.0" encoding="UTF-8"?>
<testsuites>
  <testsuite name="maestro" tests="2" failures="1">
    <testcase classname="smoke.yaml" name="smoke" time="3.200" />
    <testcase classname="pay.yaml" name="pay" time="2.100">
      <failure message="Element not found">assertVisible failed</failure>
    </testcase>
  </testsuite>
</testsuites>`
    );

    const loadedMaestro = await loadSavedIosResults(maestroDir);
    expect(loadedMaestro.format).toBe('maestro');
    expect(loadedMaestro.tests.length).toBe(2);
    expect(loadedMaestro.tests[0]?.passed).toBe(true);
    expect(loadedMaestro.tests[1]?.passed).toBe(false);
    expect(loadedMaestro.screenshots[0]?.name).toBe('checkout');
  });

  test('computes real PNG RGBA pixel diff, writes full report.json & self-contained report.html, and supports minimal mode', async () => {
    const iosDir = makeTempDir('rc-ios-');
    const outFull = makeTempDir('rc-out-full-');
    const outMinimal = makeTempDir('rc-out-min-');

    const width = 100;
    const height = 100; // 10,000 pixels -> 30 mutated pixels = 0.30% (passes <= 0.5%)
    const iosRgba = createSolidRgba(width, height, 245, 247, 250);
    const opRgba = new Uint8Array(iosRgba);
    mutatePixels(opRgba, 30, 0, 122, 255);

    const iosPng = await encodeRgbaToPng(iosRgba, width, height);
    const opPng = await encodeRgbaToPng(opRgba, width, height);

    fs.writeFileSync(path.join(iosDir, 'home.png'), iosPng);
    fs.writeFileSync(
      path.join(iosDir, 'results.json'),
      JSON.stringify({
        durationMs: 4200,
        tests: [{ name: 'smoke-home', passed: true, durationMs: 4200 }],
      })
    );
    fs.writeFileSync(
      path.join(iosDir, 'metadata.json'),
      JSON.stringify({ appearance: 'light', durationMs: 4200 })
    );

    const fullResult = await generateReportCard({
      outDir: outFull,
      title: 'Counter App Parity',
      mode: 'full',
      threshold: 0.5,
      iosResultsDir: iosDir,
      openpeach: {
        appearance: 'light',
        durationMs: 210,
        tests: [{ name: 'smoke-home', passed: true, durationMs: 210 }],
        screenshots: [{ name: 'home', pngBytes: opPng }],
      },
    });

    expect(fullResult.gradeResult.grade).toBe('A+');
    expect(fullResult.gradeResult.score).toBe(100);
    expect(fullResult.gradeResult.passed).toBe(true);
    // Accessibility absent from saved CI iOS dir -> weights redistributed 50/50
    expect(fullResult.gradeResult.categories.tests.effectiveWeight).toBe(50);
    expect(fullResult.gradeResult.categories.pixels.effectiveWeight).toBe(50);
    expect(fullResult.report.screenshots[0]?.diffPixels).toBe(30);
    expect(fullResult.report.screenshots[0]?.diffPercent).toBeCloseTo(0.3, 4);
    expect(fullResult.report.screenshots[0]?.passed).toBe(true);
    expect(fullResult.report.timing.speedupRatio).toBe(20);
    expect(fs.existsSync(fullResult.reportJsonPath)).toBe(true);
    expect(fs.existsSync(fullResult.reportHtmlPath)).toBe(true);
    expect(
      fullResult.report.screenshots[0]?.diffHeatmapPath &&
        fs.existsSync(fullResult.report.screenshots[0]!.diffHeatmapPath!)
    ).toBe(true);

    const html = fs.readFileSync(fullResult.reportHtmlPath, 'utf8');
    expect(html).toContain('Counter App Parity');
    expect(html).toContain('20.0x faster on OpenPeach');
    expect(html).toContain('data:image/png;base64,');
    expect(html).toContain('0.300% diff');
    expect(html).toContain('smoke-home');

    // Tighter threshold (0.1%) causes 0.30% diff to fail pixels -> 50/100 -> F
    const strictResult = await generateReportCard({
      outDir: outMinimal,
      mode: 'minimal',
      threshold: 0.1,
      iosResultsDir: iosDir,
      openpeach: {
        appearance: 'light',
        durationMs: 210,
        tests: [{ name: 'smoke-home', passed: true, durationMs: 210 }],
        screenshots: [{ name: 'home', pngBytes: opPng }],
      },
    });

    expect(strictResult.gradeResult.score).toBe(50);
    expect(strictResult.gradeResult.grade).toBe('F');
    expect(strictResult.gradeResult.passed).toBe(false);

    // Minimal JSON is anonymized (no local file paths or titles)
    const minimalJsonText = fs.readFileSync(strictResult.reportJsonPath, 'utf8');
    const minimalParsed = JSON.parse(minimalJsonText);
    expect(minimalParsed.mode).toBe('minimal');
    expect(minimalParsed.grade).toBe('F');
    expect(minimalParsed.weights).toEqual({ tests: 50, pixels: 50, accessibility: 0 });
    expect(minimalJsonText).not.toContain(iosDir);
    expect(minimalJsonText).not.toContain('Counter App Parity');

    // P1-5: Minimal HTML is ALSO anonymized (no paths, raw title, test names, or base64 screenshots)
    const minimalHtmlText = fs.readFileSync(strictResult.reportHtmlPath, 'utf8');
    expect(minimalHtmlText).toContain('OpenPeach Report Card (Minimal)');
    expect(minimalHtmlText).not.toContain(iosDir);
    expect(minimalHtmlText).not.toContain('Counter App Parity');
    expect(minimalHtmlText).not.toContain('smoke-home');
    expect(minimalHtmlText).not.toContain('data:image/png;base64,');
  });

  test('P1-6: parses self-closing <failure/> and <error/>, decodes XML entities, and sums durationMs across multiple JUnit XML files', async () => {
    const dir = makeTempDir('rc-junit-multi-');
    fs.writeFileSync(
      path.join(dir, 'suite-a.xml'),
      `<?xml version="1.0" encoding="UTF-8"?>
<testsuite name="a">
  <testcase name="Login &amp; Signup &lt;v1&gt;" time="1.500">
    <failure message="Expected &quot;OK&quot; &amp; got &apos;ERR&apos; &#33;" />
  </testcase>
  <testcase name="Home" time="0.500" />
</testsuite>`
    );
    fs.writeFileSync(
      path.join(dir, 'suite-b.xml'),
      `<?xml version="1.0" encoding="UTF-8"?>
<testsuite name="b">
  <testcase name="Timeout Case" time="2.250">
    <error message="Timed out &gt; 5s" />
  </testcase>
</testsuite>`
    );

    const loaded = await loadSavedIosResults(dir);
    expect(loaded.tests.length).toBe(3);
    expect(loaded.tests[0]).toMatchObject({
      name: 'Login & Signup <v1>',
      passed: false,
      error: `Expected "OK" & got 'ERR' !`,
    });
    expect(loaded.tests[1]).toMatchObject({ name: 'Home', passed: true });
    expect(loaded.tests[2]).toMatchObject({
      name: 'Timeout Case',
      passed: false,
      error: 'Timed out > 5s',
    });
    // 1500 + 500 + 2250 = 4250ms summed across both XML files
    expect(loaded.durationMs).toBe(4250);
  });
});
