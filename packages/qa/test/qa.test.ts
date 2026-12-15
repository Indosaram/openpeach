import { describe, expect as bunExpect, test } from 'bun:test';
import { FrameLoop } from '../../core/src/index';
import {
  QARunner,
  compareRgbaBuffers,
  NetworkReplayTape,
  ByteBudgetGuard,
} from '../src/index';
import { createDetoxDriver } from '../../detox/src/index';
import { createCounterApp } from '../../../examples/counter-app/app';

function createSolidRgbaBuffer(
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
    const offset = p * 4;
    buf[offset] = r;
    buf[offset + 1] = g;
    buf[offset + 2] = b;
    buf[offset + 3] = a;
  }
}

describe('compareRgbaBuffers (Pixel-Diff Grading Harness)', () => {
  test('passes at 0.20% diff (< 1.0% Peach publication bar) and highlights diffs in magenta', () => {
    const width = 100;
    const height = 100; // 10,000 total pixels -> 20 diff pixels = 0.20%
    const expected = createSolidRgbaBuffer(width, height, 40, 80, 120, 255);
    const actual = new Uint8Array(expected);
    mutatePixels(actual, 20, 200, 10, 10, 255);

    const result = compareRgbaBuffers(actual, expected, width, height);

    bunExpect(result.totalPixels).toBe(10_000);
    bunExpect(result.diffPixels).toBe(20);
    bunExpect(result.diffPercent).toBeCloseTo(0.2, 6);
    bunExpect(result.passed).toBe(true);
    bunExpect(result.diffHeatmap.length).toBe(width * height * 4);

    // Differing pixels must be solid magenta [255, 0, 255, 255]
    for (let p = 0; p < 20; p++) {
      const o = p * 4;
      bunExpect(result.diffHeatmap[o]).toBe(255);
      bunExpect(result.diffHeatmap[o + 1]).toBe(0);
      bunExpect(result.diffHeatmap[o + 2]).toBe(255);
      bunExpect(result.diffHeatmap[o + 3]).toBe(255);
    }

    // Matching pixels must be dimmed grayscale (R === G === B, alpha 255)
    for (let p = 20; p < 40; p++) {
      const o = p * 4;
      bunExpect(result.diffHeatmap[o]).toBe(result.diffHeatmap[o + 1]);
      bunExpect(result.diffHeatmap[o + 1]).toBe(result.diffHeatmap[o + 2]);
      bunExpect(result.diffHeatmap[o + 3]).toBe(255);
      bunExpect(result.diffHeatmap[o]).not.toBe(255);
    }
  });

  test('fails at 2.5% diff (exceeds < 1.0% Peach publication bar) with exact magenta heatmap count', () => {
    const width = 100;
    const height = 100; // 10,000 total pixels -> 250 diff pixels = 2.5%
    const expected = createSolidRgbaBuffer(width, height, 255, 255, 255, 255);
    const actual = new Uint8Array(expected);
    mutatePixels(actual, 250, 0, 122, 255, 255);

    const result = compareRgbaBuffers(actual, expected, width, height);

    bunExpect(result.totalPixels).toBe(10_000);
    bunExpect(result.diffPixels).toBe(250);
    bunExpect(result.diffPercent).toBeCloseTo(2.5, 6);
    bunExpect(result.passed).toBe(false);

    let magentaPixels = 0;
    for (let i = 0; i < result.diffHeatmap.length; i += 4) {
      if (
        result.diffHeatmap[i] === 255 &&
        result.diffHeatmap[i + 1] === 0 &&
        result.diffHeatmap[i + 2] === 255 &&
        result.diffHeatmap[i + 3] === 255
      ) {
        magentaPixels += 1;
      }
    }
    bunExpect(magentaPixels).toBe(250);
  });

  test('respects per-channel threshold and rejects mismatched buffer sizes', () => {
    const expected = createSolidRgbaBuffer(10, 10, 100, 100, 100, 255);
    const actual = createSolidRgbaBuffer(10, 10, 102, 98, 101, 255);

    const strict = compareRgbaBuffers(actual, expected, 10, 10, { threshold: 0 });
    bunExpect(strict.diffPixels).toBe(100);
    bunExpect(strict.passed).toBe(false);

    const tolerant = compareRgbaBuffers(actual, expected, 10, 10, { threshold: 2 });
    bunExpect(tolerant.diffPixels).toBe(0);
    bunExpect(tolerant.passed).toBe(true);

    bunExpect(() =>
      compareRgbaBuffers(new Uint8Array(8), expected, 10, 10)
    ).toThrow(RangeError);
  });
});

describe('NetworkReplayTape (Deterministic Network Replay)', () => {
  test('records, serializes to JSON, and deterministically replays responses with hit/miss tracking', () => {
    const tape = new NetworkReplayTape();
    const tasksEndpoint = '/v1/tasks';
    const missingEndpoint = '/v1/tasks/99';

    tape.record('get', tasksEndpoint, {
      status: 200,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ tasks: ['Verify layout', 'Run CI'] }),
    });
    tape.record('POST', tasksEndpoint, {
      status: 201,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'task-42', ok: true }),
    });

    const jsonFixture = tape.toJSON();
    const restored = NetworkReplayTape.fromJSON(jsonFixture);

    // Deterministic serialization round-trip
    bunExpect(restored.toJSON()).toBe(jsonFixture);

    const hit1 = restored.replay('GET', tasksEndpoint);
    bunExpect(hit1).not.toBeNull();
    bunExpect(hit1?.status).toBe(200);
    bunExpect(JSON.parse(hit1!.body)).toEqual({ tasks: ['Verify layout', 'Run CI'] });

    // Mutating returned object does not corrupt tape
    hit1!.headers['x-mutated'] = 'true';
    const hit2 = restored.replay('GET', tasksEndpoint);
    bunExpect(hit2?.headers['x-mutated']).toBeUndefined();

    const miss = restored.replay('DELETE', missingEndpoint);
    bunExpect(miss).toBeNull();

    bunExpect(restored.getStats()).toEqual({
      hits: 2,
      misses: 1,
      recordedCount: 2,
    });
  });

  test('createFetch replays recorded responses and enforces strict mode on misses', async () => {
    const tape = new NetworkReplayTape();
    const healthEndpoint = '/v1/health';
    const unrecordedEndpoint = '/v1/unrecorded';

    tape.record('GET', healthEndpoint, {
      status: 200,
      headers: { 'content-type': 'application/json' },
      body: '{"status":"ok"}',
    });

    const replayFetch = tape.createFetch({ strict: true });
    const res = await replayFetch(healthEndpoint);
    bunExpect(res.status).toBe(200);
    bunExpect(await res.json()).toEqual({ status: 'ok' });

    await bunExpect(replayFetch(unrecordedEndpoint)).rejects.toThrow(
      /NetworkReplayTape miss/
    );

    bunExpect(tape.getStats()).toEqual({
      hits: 1,
      misses: 1,
      recordedCount: 1,
    });
  });
});

describe('ByteBudgetGuard (CI Bundle Byte-Budget Enforcement)', () => {
  test('passes within per-module and total startup budgets with exact headroom deltas', () => {
    const guard = new ByteBudgetGuard({
      totalMaxBytes: 50_000,
      modules: {
        core: 20_000,
        sdk: 15_000,
        qa: 15_000,
      },
    });

    const report = guard.evaluate({
      core: 18_500,
      sdk: 12_000,
      qa: 14_500,
    });

    bunExpect(report.passed).toBe(true);
    bunExpect(report.totalActualBytes).toBe(45_000);
    bunExpect(report.totalBudgetBytes).toBe(50_000);
    bunExpect(report.totalDeltaBytes).toBe(-5_000);
    bunExpect(report.totalOverflowBytes).toBe(0);
    bunExpect(report.violations).toEqual([]);

    const coreModule = report.modules.find((m) => m.module === 'core')!;
    bunExpect(coreModule.deltaBytes).toBe(-1_500);
    bunExpect(coreModule.overflowBytes).toBe(0);
    bunExpect(coreModule.passed).toBe(true);
  });

  test('fails with exact overflow bytes when per-module and total budgets are exceeded', () => {
    const guard = new ByteBudgetGuard({
      totalMaxBytes: 40_000,
      modules: {
        core: 20_000,
        sdk: 15_000,
      },
    });

    const report = guard.evaluate({
      core: 21_250, // +1,250 overflow
      sdk: 19_500,  // +4,500 overflow -> total 40,750 (+750 total overflow)
    });

    bunExpect(report.passed).toBe(false);
    bunExpect(report.totalActualBytes).toBe(40_750);
    bunExpect(report.totalDeltaBytes).toBe(750);
    bunExpect(report.totalOverflowBytes).toBe(750);

    const coreRes = report.modules.find((m) => m.module === 'core')!;
    const sdkRes = report.modules.find((m) => m.module === 'sdk')!;
    bunExpect(coreRes.overflowBytes).toBe(1_250);
    bunExpect(coreRes.passed).toBe(false);
    bunExpect(sdkRes.overflowBytes).toBe(4_500);
    bunExpect(sdkRes.passed).toBe(false);
    bunExpect(report.violations.length).toBe(3);

    bunExpect(() => guard.assert({ core: 21_250, sdk: 19_500 })).toThrow(
      /ByteBudgetGuard failed/
    );
  });

  test('measureBuffers computes accurate UTF-8 and binary byte sizes', () => {
    const sizes = ByteBudgetGuard.measureBuffers({
      ascii: 'hello',
      utf8: '🍑', // 4 bytes in UTF-8
      bin: new Uint8Array(32),
    });

    bunExpect(sizes).toEqual({
      ascii: 5,
      utf8: 4,
      bin: 32,
    });
  });
});

describe('createDetoxDriver (Detox-Compatible Driver on Real FrameLoop)', () => {
  test('executes full tap, typeText, scroll, by.id, by.text, and expect flows against FrameLoop', async () => {
    const app = createCounterApp();
    const loop = new FrameLoop({ renderRoot: app.render, profile: 'iphone-17-pro' });
    const qa = new QARunner(loop);
    const { by, element, expect } = createDetoxDriver(qa);

    // Initial state assertions via by.id and by.text
    await expect(element(by.id('nav-title'))).toBeVisible();
    await expect(element(by.id('nav-title'))).toHaveText('OpenPeach');
    await expect(element(by.id('counter-value'))).toHaveText('Count: 0');
    await expect(element(by.text('+1 Increment'))).toBeVisible();

    // Tap by.id and advance spring frames
    await element(by.id('btn-inc')).tap();
    qa.advanceFrames(6);
    await expect(element(by.id('counter-value'))).toHaveText('Count: 1');

    // Tap by.text (matches Button accessibilityLabel)
    await element(by.text('+1 Increment')).tap();
    qa.advanceFrames(6);
    await expect(element(by.id('counter-value'))).toHaveText('Count: 2');

    // Type text into TextInput and submit via Add button
    await element(by.id('task-input')).typeText('Verify pixel-diff bar');
    await element(by.id('btn-add-task')).tap();
    qa.advanceFrames(4);
    await expect(element(by.id('task-text-0'))).toBeVisible();
    await expect(element(by.id('task-text-0'))).toHaveText('Verify pixel-diff bar');

    // Scroll ScrollView and verify state updated on the live app
    await element(by.id('task-list')).scroll(120);
    bunExpect(app.state.scrollOffset).toBe(120);

    // Reset counter via by.id
    await element(by.id('btn-reset')).tap();
    qa.advanceFrames(6);
    await expect(element(by.id('counter-value'))).toHaveText('Count: 0');

    // Negative assertions & failure paths
    await expect(element(by.id('does-not-exist'))).not.toBeVisible();
    await bunExpect(
      expect(element(by.id('counter-value'))).toHaveText('Count: 999')
    ).rejects.toThrow(/Detox assertion failed/);
    await bunExpect(
      expect(element(by.id('does-not-exist'))).toBeVisible()
    ).rejects.toThrow(/Detox assertion failed/);
  });
});
