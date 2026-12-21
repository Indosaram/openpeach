/**
 * Goal G3 — Browser-Runtime Coasting-Tap Arrest Parity & Cross-Runtime A/B Harness Tests
 *
 * Verifies:
 *   1. Landmarks browser-runtime (`createBrowserLandmarksRuntime`):
 *      - Fling -> touch-down / tap while coasting arrests scroll without activating row.
 *      - Subsequent tap at rest activates the landmark row once.
 *      - Direct `handleTap` while coasting also arrests scroll and suppresses activation.
 *   2. C1 Interactive Showcase browser-runtime (`createBrowserC1ShowcaseRuntime`):
 *      - Fling -> pointerDown/pointerUp/handleTap while coasting arrests scroll without activating row.
 *      - Direct `handleTap` while coasting arrests scroll without activating row.
 *      - Subsequent tap at rest activates the row once.
 *      - Tapping outside controls (`c1-open-modal-btn`, `c1-nav-push-btn`) activates immediately
 *        without arresting the coasting list.
 *   3. Cross-runtime A/B interaction parity harness (`runCoastingTapParityAB`):
 *      - 100% parity across FrameLoop, browser-runtime, and iOS reference oracle.
 *      - Writes real JSON report artifact to evidence path.
 *      - Supports live `xcode-simctl` probe mode via injectable `ProcessRunner`.
 */

import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import {
  createBrowserC1ShowcaseRuntime,
  createBrowserLandmarksRuntime,
} from '../../web/src/browser-runtime.ts';
import {
  runCoastingTapParityAB,
  type ProcessRunner,
} from '../src/index.ts';

const FRAME_MS = 1000 / 60;
const REPORT_ARTIFACT_PATH =
  '/Users/indo/code/project/openpeach/.omo/ulw-loop/launch-parity-complete-20261218-1600/evidence/g3-ab-parity-report.json';

const LANDMARKS_FIXTURE = Array.from({ length: 12 }, (_, idx) => ({
  id: 1001 + idx,
  name: `Landmark ${idx + 1}`,
  park: `National Park ${idx + 1}`,
  state: 'California',
  description: `Scenic trail and vista point #${idx + 1}.`,
  isFavorite: idx % 2 === 0,
  imageName: `landmark_${idx + 1}`,
  coordinates: { latitude: 37.7 + idx * 0.05, longitude: -119.5 - idx * 0.05 },
}));

function findVisibleNodeByPrefix(
  node: any,
  prefix: string,
  minY: number,
  maxY: number
): { testID: string; cx: number; cy: number } | null {
  if (!node || typeof node !== 'object') return null;
  if (typeof node.testID === 'string' && node.testID.startsWith(prefix)) {
    const r = node.presentationRect || node.modelRect;
    if (r && r.width > 0 && r.height > 0) {
      const cy = r.y + r.height / 2;
      if (cy >= minY && cy <= maxY) {
        return { testID: node.testID, cx: r.x + r.width / 2, cy };
      }
    }
  }
  for (const child of node.children ?? []) {
    const hit = findVisibleNodeByPrefix(child, prefix, minY, maxY);
    if (hit) return hit;
  }
  return null;
}

const LANDMARKS_WASM_CANDIDATES = [
  path.resolve(import.meta.dir, '../../web/public/openpeach_landmarks.wasm'),
  '/Users/indo/code/project/openpeach/packages/web/public/openpeach_landmarks.wasm',
];
const hasLandmarksWasm = LANDMARKS_WASM_CANDIDATES.some((p) => existsSync(p));

async function createTestLandmarksRuntime() {
  const wasmPath = LANDMARKS_WASM_CANDIDATES.find((p) => existsSync(p));
  if (!wasmPath) {
    throw new Error('openpeach_landmarks.wasm not found in worktree or main repo');
  }
  const wasmBytes = new Uint8Array(readFileSync(wasmPath));
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.includes('openpeach_landmarks.wasm') || url.includes('openpeach_swift.wasm')) {
      return new Response(wasmBytes, {
        status: 200,
        headers: { 'content-type': 'application/wasm', etag: '"test-landmarks-wasm"' },
      });
    }
    if (url.includes('landmarkData.json')) {
      return new Response(JSON.stringify(LANDMARKS_FIXTURE), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    return new Response(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), {
      status: 200,
      headers: { 'content-type': 'image/jpeg' },
    });
  }) as typeof fetch;

  try {
    return await createBrowserLandmarksRuntime({
      width: 393,
      height: 852,
      cache: null,
      revalidateEtag: false,
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
}

describe('Goal G3 — Browser-Runtime Coasting-Tap Arrest Parity', () => {
  test.skipIf(!hasLandmarksWasm)('Landmarks browser-runtime: touch-down/tap while coasting arrests scroll without activating row; tap at rest activates once', async () => {
    const rt = await createTestLandmarksRuntime();
    rt.render();
    expect(rt.getState().screen).toBe('list');

    // 1. Fling the Landmarks list with touch gesture
    let ts = 1000;
    rt.handleTouchStart(640, ts);
    ts += 16;
    rt.handleTouchMove(480, ts);
    ts += 16;
    rt.handleTouchMove(300, ts);
    ts += 16;
    rt.handleTouchEnd(ts);

    let frame = rt.render();
    for (let i = 0; i < 6; i++) {
      const stepped = rt.stepScroll(FRAME_MS);
      if (stepped) frame = stepped;
    }

    expect(rt.isScrolling()).toBe(true);
    expect(rt.getScrollState().settled).toBe(false);
    expect(Math.abs(rt.getScrollState().velocity)).toBeGreaterThan(0);
    expect(rt.getScrollState().offset).toBeGreaterThan(0);

    // 2. Touch-down + touch-up + tap on a visible landmark row while coasting
    const rects = rt.getInteractiveRects();
    const rowEntry = Object.entries(rects).find(
      ([key, r]) => key.startsWith('landmark-row-') && r.cy >= 160 && r.cy <= 760
    );
    expect(rowEntry).toBeDefined();
    const [, rowRect] = rowEntry!;

    ts += 100;
    rt.handleTouchStart(rowRect.cy, ts);
    expect(rt.isScrolling()).toBe(false);
    expect(rt.getScrollState().settled).toBe(true);
    expect(rt.getScrollState().velocity).toBe(0);
    const arrestedOffset = rt.getScrollState().offset;

    ts += 20;
    rt.handleTouchEnd(ts);
    const tapDuringCoast = rt.handleTap(rowRect.cx, rowRect.cy);
    expect(tapDuringCoast).toBeNull();
    expect(rt.getState().screen).toBe('list');

    // 3. Subsequent ticks do NOT drift offset
    for (let i = 0; i < 10; i++) {
      expect(rt.stepScroll(FRAME_MS)).toBeNull();
    }
    expect(rt.getScrollState().offset).toBeCloseTo(arrestedOffset, 3);
    expect(rt.getScrollState().velocity).toBe(0);

    // 4. Tap at rest activates the landmark row and navigates to detail
    const tapAtRest = rt.handleTap(rowRect.cx, rowRect.cy);
    expect(tapAtRest).not.toBeNull();
    expect(rt.getState().screen).not.toBe('list');

    // 5. Navigate back, fling via wheel, and verify direct handleTap arrests & suppresses
    rt.navigateBack();
    rt.render();
    rt.handleWheel(160, FRAME_MS);
    for (let i = 0; i < 4; i++) {
      rt.stepScroll(FRAME_MS);
    }
    expect(rt.isScrolling()).toBe(true);
    const rects2 = rt.getInteractiveRects();
    const rowEntry2 = Object.entries(rects2).find(
      ([key, r]) => key.startsWith('landmark-row-') && r.cy >= 160 && r.cy <= 760
    );
    expect(rowEntry2).toBeDefined();
    const [, rowRect2] = rowEntry2!;

    const directCoastTap = rt.handleTap(rowRect2.cx, rowRect2.cy);
    expect(directCoastTap).toBeNull();
    expect(rt.isScrolling()).toBe(false);
    expect(rt.getScrollState().settled).toBe(true);
    expect(rt.getScrollState().velocity).toBe(0);
    expect(rt.getState().screen).toBe('list');

    const directRestTap = rt.handleTap(rowRect2.cx, rowRect2.cy);
    expect(directRestTap).not.toBeNull();
    expect(rt.getState().screen).not.toBe('list');
  });

  test('C1 Showcase browser-runtime: pointerDown/tap while coasting arrests scroll without activating row; rest tap activates once; outside controls work without arresting', async () => {
    const rt = await createBrowserC1ShowcaseRuntime({ width: 393, height: 852 });
    rt.render();

    const rects = rt.getInteractiveRects();
    const listRect = rects['c1-flatlist']!;
    const modalBtn = rects['c1-open-modal-btn']!;
    const navPushBtn = rects['c1-nav-push-btn']!;
    expect(listRect).toBeDefined();
    expect(modalBtn).toBeDefined();
    expect(navPushBtn).toBeDefined();

    // 1. Fling c1-flatlist
    let ts = 2000;
    const startY = listRect.y + listRect.height * 0.78;
    const midY = listRect.y + listRect.height * 0.48;
    const endY = listRect.y + listRect.height * 0.22;
    rt.handlePointerDown(listRect.cx, startY, ts);
    ts += 16;
    rt.handlePointerMove(listRect.cx, midY, ts);
    ts += 16;
    rt.handlePointerMove(listRect.cx, endY, ts);
    ts += 16;
    rt.handlePointerUp(listRect.cx, endY, ts);

    let scene = rt.render();
    for (let i = 0; i < 6; i++) {
      const stepped = rt.stepScroll(FRAME_MS);
      if (stepped) scene = stepped;
    }

    expect(rt.isScrolling()).toBe(true);
    expect(rt.getScrollState().settled).toBe(false);
    expect(Math.abs(rt.getScrollState().velocity)).toBeGreaterThan(0);

    // 2. Tap a visible row while coasting (full browser pointerDown -> pointerUp -> handleTap)
    const visibleRow = findVisibleNodeByPrefix(
      scene.scene,
      'c1-row-',
      listRect.y + 8,
      listRect.y + listRect.height - 8
    );
    expect(visibleRow).not.toBeNull();

    ts += 100;
    rt.handlePointerDown(visibleRow!.cx, visibleRow!.cy, ts);
    expect(rt.isScrolling()).toBe(false);
    expect(rt.getScrollState().settled).toBe(true);
    expect(rt.getScrollState().velocity).toBe(0);
    const arrestedOffset = rt.getScrollState().offset;

    ts += 20;
    rt.handlePointerUp(visibleRow!.cx, visibleRow!.cy, ts);
    const suppressed = rt.handleTap(visibleRow!.cx, visibleRow!.cy);
    expect(suppressed).toBeNull();
    expect(rt.getState().rowActivationCount).toBe(0);

    // 3. Subsequent ticks must not drift offset
    for (let i = 0; i < 10; i++) {
      expect(rt.stepScroll(FRAME_MS)).toBeNull();
    }
    expect(rt.getScrollState().offset).toBeCloseTo(arrestedOffset, 3);

    // 4. Tap at rest activates the row exactly once
    ts += 120;
    rt.handlePointerDown(visibleRow!.cx, visibleRow!.cy, ts);
    ts += 20;
    rt.handlePointerUp(visibleRow!.cx, visibleRow!.cy, ts);
    const activated = rt.handleTap(visibleRow!.cx, visibleRow!.cy);
    expect(activated).not.toBeNull();
    expect(rt.getState().rowActivationCount).toBe(1);
    expect(rt.getState().lastActivatedRowId).toBe(visibleRow!.testID);

    // 5. Fling again and verify direct handleTap arrests & suppresses
    rt.scrollBy(180);
    for (let i = 0; i < 4; i++) {
      const stepped = rt.stepScroll(FRAME_MS);
      if (stepped) scene = stepped;
    }
    expect(rt.isScrolling()).toBe(true);
    const visibleRow2 = findVisibleNodeByPrefix(
      scene.scene,
      'c1-row-',
      listRect.y + 8,
      listRect.y + listRect.height - 8
    );
    expect(visibleRow2).not.toBeNull();

    expect(rt.handleTap(visibleRow2!.cx, visibleRow2!.cy)).toBeNull();
    expect(rt.isScrolling()).toBe(false);
    expect(rt.getScrollState().velocity).toBe(0);
    expect(rt.getState().rowActivationCount).toBe(1);

    // Subsequent direct tap at rest activates once more
    expect(rt.handleTap(visibleRow2!.cx, visibleRow2!.cy)).not.toBeNull();
    expect(rt.getState().rowActivationCount).toBe(2);

    // 6. Fling again and tap outside controls (modal button + nav push) without arresting scroll
    rt.scrollBy(180);
    for (let i = 0; i < 3; i++) {
      rt.stepScroll(FRAME_MS);
    }
    expect(rt.isScrolling()).toBe(true);
    const velBeforeOutside = rt.getScrollState().velocity;
    expect(velBeforeOutside).toBeGreaterThan(0);

    rt.handleTap(modalBtn.cx, modalBtn.cy);
    expect(rt.getState().modalOpen).toBe(true);
    expect(rt.isScrolling()).toBe(true);
    expect(rt.getScrollState().settled).toBe(false);
    expect(rt.getScrollState().velocity).toBe(velBeforeOutside);

    // Dismiss modal, then verify nav push button also activates without arresting scroll
    const dismissBtn = rt.getInteractiveRects()['c1-modal-dismiss-btn']!;
    expect(dismissBtn).toBeDefined();
    rt.handleTap(dismissBtn.cx, dismissBtn.cy);
    expect(rt.getState().modalOpen).toBe(false);
    expect(rt.isScrolling()).toBe(true);

    rt.handleTap(navPushBtn.cx, navPushBtn.cy);
    expect(rt.getState().navDepth).toBe(1);
    expect(rt.isScrolling()).toBe(true);
    expect(rt.getScrollState().settled).toBe(false);
  });
});

describe('Goal G3 — Cross-Runtime A/B Interaction Parity Harness', () => {
  test('runCoastingTapParityAB achieves 100% parity across FrameLoop, browser-runtime, and iOS reference and writes JSON artifact', async () => {
    const report = await runCoastingTapParityAB({
      reportOutPath: REPORT_ARTIFACT_PATH,
    });

    expect(report.allPassed).toBe(true);
    expect(report.mismatches).toEqual([]);
    expect(report.referenceMode).toBe('ios-uiscrollview-contract');

    for (const outcome of [
      report.parityMatrix.frameLoop,
      report.parityMatrix.browserRuntime,
      report.parityMatrix.iosReference,
    ]) {
      expect(outcome.coastingBeforeTap).toBe(true);
      expect(outcome.tapWhileCoastingArrestedScroll).toBe(true);
      expect(outcome.tapWhileCoastingActivatedRow).toBe(false);
      expect(outcome.offsetDriftedAfterArrest).toBe(false);
      expect(outcome.tapAtRestActivatedRow).toBe(true);
      expect(outcome.siblingControlActivatedWithoutArrest).toBe(true);
      expect(outcome.parityPassed).toBe(true);
    }

    expect(existsSync(REPORT_ARTIFACT_PATH)).toBe(true);
    const parsed = JSON.parse(readFileSync(REPORT_ARTIFACT_PATH, 'utf8'));
    expect(parsed.allPassed).toBe(true);
    expect(parsed.referenceMode).toBe('ios-uiscrollview-contract');
    expect(parsed.parityMatrix.frameLoop.parityPassed).toBe(true);
    expect(parsed.parityMatrix.browserRuntime.parityPassed).toBe(true);
    expect(parsed.parityMatrix.iosReference.parityPassed).toBe(true);
  });

  test('runCoastingTapParityAB supports live xcode-simctl probe mode via ProcessRunner', async () => {
    let capturedEnv: Record<string, string | undefined> | undefined;
    const mockRunner: ProcessRunner = {
      async run(_cmd, _args, opts) {
        capturedEnv = opts?.env;
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            coastingBeforeTap: true,
            tapWhileCoastingArrestedScroll: true,
            tapWhileCoastingActivatedRow: false,
            offsetDriftedAfterArrest: false,
            tapAtRestActivatedRow: true,
            siblingControlActivatedWithoutArrest: true,
            metrics: {
              velocityBeforeTap: 1420.5,
              offsetBeforeTap: 148.2,
              offsetAfterArrest: 148.2,
              offsetAfterPostArrestTicks: 148.2,
              velocityAfterArrest: 0,
              rowActivationsDuringCoastTap: 0,
              rowActivationsAfterRestTap: 1,
              siblingActivationsWhileCoasting: 1,
            },
          }),
          stderr: '',
          timedOut: false,
          aborted: false,
          durationMs: 42,
        };
      },
    };

    const report = await runCoastingTapParityAB({
      xcodeSimctl: {
        udid: '95557924-DA41-46D2-B839-57EAE7E9F19F',
        bundleId: 'com.openpeach.Landmarks',
        probeCommand: ['xcrun', 'simctl', 'spawn', '95557924-DA41-46D2-B839-57EAE7E9F19F', 'probe'],
        processRunner: mockRunner,
      },
    });

    expect(report.referenceMode).toBe('xcode-simctl');
    expect(report.simulator?.udid).toBe('95557924-DA41-46D2-B839-57EAE7E9F19F');
    expect(capturedEnv?.OPENPEACH_SIM_UDID).toBe('95557924-DA41-46D2-B839-57EAE7E9F19F');
    expect(capturedEnv?.OPENPEACH_SIM_BUNDLE_ID).toBe('com.openpeach.Landmarks');
    expect(report.allPassed).toBe(true);
    expect(report.mismatches).toEqual([]);
  });
});
