/**
 * OpenPeach QA — Cross-Runtime A/B Interaction Parity Harness
 *
 * Executes the `@onlyapps_org` coasting-tap scenario ("fling the same list, then
 * tap a row while it's still coasting. Compare whether the tap stops the scroll
 * or activates the row on each runtime") across:
 *   1. OpenPeach `FrameLoop` (RN ScrollView / FlatList runtime)
 *   2. OpenPeach `browser-runtime` (Web simulator runtime)
 *   3. Reference iOS runtime: live Xcode iOS Simulator (`xcrun simctl` / XCUITest
 *      probe when a booted simulator + probe command is configured) OR the
 *      built-in real-iOS `UIScrollView` contract oracle (`ios-uiscrollview-contract`)
 *      for headless/CI execution.
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { FrameLoop } from '../../core/src/frameloop.ts';
import { Pressable, ScrollView, Text, View } from '../../react-native/src/index.ts';
import { createBrowserC1ShowcaseRuntime } from '../../web/src/browser-runtime.ts';
import { defaultProcessRunner, type ProcessRunner } from './native-ios-backend.ts';
import { discoverSimulator, type SimDevice } from './simctl-oracle.ts';

const FRAME_MS = 1000 / 60;

export const COASTING_TAP_SCENARIO_ID =
  'coasting-tap-arrest-vs-row-activation (@onlyapps_org)';

export type ReferenceIosMode = 'xcode-simctl' | 'ios-uiscrollview-contract';

export type CoastingTapRuntimeId =
  | 'openpeach-frameloop'
  | 'openpeach-browser-runtime'
  | 'ios-reference';

export type CoastingTapParityField =
  | 'coastingBeforeTap'
  | 'tapWhileCoastingArrestedScroll'
  | 'tapWhileCoastingActivatedRow'
  | 'offsetDriftedAfterArrest'
  | 'tapAtRestActivatedRow'
  | 'siblingControlActivatedWithoutArrest';

export interface CoastingTapMetrics {
  velocityBeforeTap: number;
  offsetBeforeTap: number;
  offsetAfterArrest: number;
  offsetAfterPostArrestTicks: number;
  velocityAfterArrest: number;
  rowActivationsDuringCoastTap: number;
  rowActivationsAfterRestTap: number;
  siblingActivationsWhileCoasting: number;
}

export interface CoastingTapOutcome {
  runtime: CoastingTapRuntimeId;
  label: string;
  coastingBeforeTap: boolean;
  tapWhileCoastingArrestedScroll: boolean;
  tapWhileCoastingActivatedRow: boolean;
  offsetDriftedAfterArrest: boolean;
  tapAtRestActivatedRow: boolean;
  siblingControlActivatedWithoutArrest: boolean;
  parityPassed: boolean;
  metrics: CoastingTapMetrics;
  notes?: string;
}

export interface CoastingTapParityMismatch {
  runtime: CoastingTapRuntimeId;
  field: CoastingTapParityField;
  expected: boolean;
  actual: boolean;
}

export interface XcodeSimctlProbeConfig {
  /** Booted simulator UDID; auto-discovered via `discoverSimulator` when omitted. */
  udid?: string;
  /** Optional iOS app bundle identifier installed on the booted simulator. */
  bundleId?: string;
  /**
   * Executable command (e.g. `['xcodebuild', 'test-without-building', ...]` or a
   * custom XCUITest / simctl runner) that prints a JSON object containing the 6
   * boolean coasting-tap outcome fields (and optional `metrics`).
   */
  probeCommand?: string[];
  /** Injectable process runner for deterministic testing (defaults to `defaultProcessRunner`). */
  processRunner?: ProcessRunner;
  /** Timeout in milliseconds for the live Xcode probe (default 30_000). */
  timeoutMs?: number;
  /** When true, throw if the configured Xcode simulator probe fails instead of falling back to the contract oracle. */
  strictXcode?: boolean;
}

export interface CoastingTapParityABOptions {
  /** Initial fling velocity in pt/s for FrameLoop (default 1600). */
  flingVelocity?: number;
  /** Number of 60Hz frames to coast before tapping (default 6). */
  coastFrames?: number;
  /** Number of 60Hz frames after arrest to verify zero offset drift (default 10). */
  postArrestFrames?: number;
  /** Optional live Xcode iOS Simulator probe configuration. */
  xcodeSimctl?: XcodeSimctlProbeConfig;
  /** Optional file path where the JSON parity report artifact will be written. */
  reportOutPath?: string;
}

export interface CoastingTapParityABReport {
  scenario: string;
  timestamp: string;
  referenceMode: ReferenceIosMode;
  simulator?: {
    udid: string;
    name: string;
    runtime: string;
  };
  allPassed: boolean;
  parityMatrix: {
    frameLoop: CoastingTapOutcome;
    browserRuntime: CoastingTapOutcome;
    iosReference: CoastingTapOutcome;
  };
  mismatches: CoastingTapParityMismatch[];
}

const EXPECTED_IOS_CONTRACT: Record<CoastingTapParityField, boolean> = {
  coastingBeforeTap: true,
  tapWhileCoastingArrestedScroll: true,
  tapWhileCoastingActivatedRow: false,
  offsetDriftedAfterArrest: false,
  tapAtRestActivatedRow: true,
  siblingControlActivatedWithoutArrest: true,
};

const PARITY_FIELDS: CoastingTapParityField[] = [
  'coastingBeforeTap',
  'tapWhileCoastingArrestedScroll',
  'tapWhileCoastingActivatedRow',
  'offsetDriftedAfterArrest',
  'tapAtRestActivatedRow',
  'siblingControlActivatedWithoutArrest',
];

function evaluateOutcomeParity(
  outcome: Omit<CoastingTapOutcome, 'parityPassed'>,
  reference: Record<CoastingTapParityField, boolean> = EXPECTED_IOS_CONTRACT
): CoastingTapOutcome {
  const parityPassed = PARITY_FIELDS.every((field) => outcome[field] === reference[field]);
  return { ...outcome, parityPassed };
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function findNodeRectByPrefix(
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
    const hit = findNodeRectByPrefix(child, prefix, minY, maxY);
    if (hit) return hit;
  }
  return null;
}

/**
 * Probe 1: OpenPeach `FrameLoop` (RN ScrollView + Pressable rows + sibling header button).
 */
export function runFrameLoopCoastingTapProbe(
  flingVelocity = 1600,
  coastFrames = 6,
  postArrestFrames = 10
): CoastingTapOutcome {
  let scrollOffset = 0;
  let headerClicks = 0;
  const pressedRows: number[] = [];

  const loop = new FrameLoop({
    profile: 'iphone-17-pro',
    renderRoot: () =>
      View(
        { style: { width: 393, height: 600, flexDirection: 'column' } },
        Pressable(
          {
            testID: 'ab-header-btn',
            onPress: () => {
              headerClicks += 1;
            },
            style: { width: 393, height: 60 },
          },
          Text('Header Action')
        ),
        ScrollView(
          {
            testID: 'ab-scroll',
            scrollOffset,
            onScroll: (deltaY: number) => {
              scrollOffset = Math.max(0, scrollOffset + deltaY);
            },
            style: { width: 393, height: 540 },
          },
          ...Array.from({ length: 30 }, (_, i) =>
            Pressable(
              {
                testID: `ab-row-${i}`,
                onPress: () => pressedRows.push(i),
                style: { width: 393, height: 50 },
              },
              Text(`Row ${i}`)
            )
          )
        )
      ),
  });

  // 1. Fling the list and coast
  loop.enqueueInput({ type: 'scrollEnd', testID: 'ab-scroll', velocityY: flingVelocity });
  for (let i = 0; i < coastFrames; i++) {
    loop.step(FRAME_MS);
  }
  const beforeTapState = loop.getScrollState('ab-scroll');
  const velocityBeforeTap = beforeTapState?.velocity ?? 0;
  const offsetBeforeTap = scrollOffset;
  const coastingBeforeTap =
    beforeTapState !== null &&
    !beforeTapState.settled &&
    !beforeTapState.dragging &&
    Math.abs(velocityBeforeTap) > 0 &&
    offsetBeforeTap > 0;

  // 2. Tap a visible row while coasting (pointerDown -> pointerUp)
  const tapX = 196;
  const tapY = 235;
  loop.enqueueInput({ type: 'pointerDown', x: tapX, y: tapY });
  loop.step(FRAME_MS);
  const arrestedState = loop.getScrollState('ab-scroll');
  const velocityAfterArrest = arrestedState?.velocity ?? 0;
  const offsetAfterArrest = scrollOffset;

  loop.enqueueInput({ type: 'pointerUp', x: tapX, y: tapY });
  loop.step(FRAME_MS);
  const rowActivationsDuringCoastTap = pressedRows.length;
  const tapWhileCoastingArrestedScroll =
    arrestedState !== null && arrestedState.settled && velocityAfterArrest === 0;
  const tapWhileCoastingActivatedRow = rowActivationsDuringCoastTap > 0;

  // 3. Verify zero offset drift after arrest
  for (let i = 0; i < postArrestFrames; i++) {
    loop.step(FRAME_MS);
  }
  const offsetAfterPostArrestTicks = scrollOffset;
  const offsetDriftedAfterArrest = Math.abs(offsetAfterPostArrestTicks - offsetAfterArrest) > 0.01;

  // 4. Subsequent tap at rest activates the row once
  loop.enqueueInput({ type: 'pointerDown', x: tapX, y: tapY });
  loop.step(FRAME_MS);
  loop.enqueueInput({ type: 'pointerUp', x: tapX, y: tapY });
  loop.step(FRAME_MS);
  const rowActivationsAfterRestTap = pressedRows.length - rowActivationsDuringCoastTap;
  const tapAtRestActivatedRow = rowActivationsAfterRestTap === 1;

  // 5. Fling again and tap sibling header button outside the list
  loop.enqueueInput({ type: 'scrollEnd', testID: 'ab-scroll', velocityY: flingVelocity });
  for (let i = 0; i < coastFrames; i++) {
    loop.step(FRAME_MS);
  }
  const beforeSiblingOffset = scrollOffset;
  loop.enqueueInput({ type: 'tap', x: 196, y: 30 });
  loop.step(FRAME_MS);
  const afterSiblingState = loop.getScrollState('ab-scroll');
  const siblingControlActivatedWithoutArrest =
    headerClicks === 1 &&
    afterSiblingState !== null &&
    !afterSiblingState.settled &&
    Math.abs(afterSiblingState.velocity) > 0 &&
    scrollOffset > beforeSiblingOffset;

  return evaluateOutcomeParity({
    runtime: 'openpeach-frameloop',
    label: 'OpenPeach FrameLoop (RN ScrollView)',
    coastingBeforeTap,
    tapWhileCoastingArrestedScroll,
    tapWhileCoastingActivatedRow,
    offsetDriftedAfterArrest,
    tapAtRestActivatedRow,
    siblingControlActivatedWithoutArrest,
    metrics: {
      velocityBeforeTap: round2(velocityBeforeTap),
      offsetBeforeTap: round2(offsetBeforeTap),
      offsetAfterArrest: round2(offsetAfterArrest),
      offsetAfterPostArrestTicks: round2(offsetAfterPostArrestTicks),
      velocityAfterArrest: round2(velocityAfterArrest),
      rowActivationsDuringCoastTap,
      rowActivationsAfterRestTap,
      siblingActivationsWhileCoasting: headerClicks,
    },
  });
}

/**
 * Probe 2: OpenPeach `browser-runtime` (C1 Interactive Showcase Web Simulator Runtime).
 */
export async function runBrowserRuntimeCoastingTapProbe(
  coastFrames = 6,
  postArrestFrames = 10
): Promise<CoastingTapOutcome> {
  const rt = await createBrowserC1ShowcaseRuntime({ width: 393, height: 852 });
  rt.render();

  const rects = rt.getInteractiveRects();
  const listRect = rects['c1-flatlist'];
  const modalBtn = rects['c1-open-modal-btn'];
  if (!listRect || !modalBtn) {
    throw new Error('runBrowserRuntimeCoastingTapProbe: missing c1-flatlist or c1-open-modal-btn rect');
  }

  // 1. Fling c1-flatlist via pointerDown -> fast upward pointerMove -> pointerUp
  const flingX = listRect.cx;
  const startY = listRect.y + listRect.height * 0.78;
  const midY = listRect.y + listRect.height * 0.48;
  const endY = listRect.y + listRect.height * 0.22;
  let ts = 1000;
  rt.handlePointerDown(flingX, startY, ts);
  ts += 16;
  rt.handlePointerMove(flingX, midY, ts);
  ts += 16;
  rt.handlePointerMove(flingX, endY, ts);
  ts += 16;
  rt.handlePointerUp(flingX, endY, ts);

  let latestScene = rt.render();
  for (let i = 0; i < coastFrames; i++) {
    const stepped = rt.stepScroll(FRAME_MS);
    if (stepped) latestScene = stepped;
  }

  const beforeTapState = rt.getScrollState();
  const velocityBeforeTap = beforeTapState.velocity;
  const offsetBeforeTap = beforeTapState.offset;
  const coastingBeforeTap =
    rt.isScrolling() &&
    !beforeTapState.settled &&
    !beforeTapState.dragging &&
    Math.abs(velocityBeforeTap) > 0 &&
    offsetBeforeTap > 0;

  // 2. Tap a visible row inside the coasting list (full browser pointerDown -> pointerUp -> handleTap)
  const visibleRow = findNodeRectByPrefix(
    latestScene.scene,
    'c1-row-',
    listRect.y + 8,
    listRect.y + listRect.height - 8
  );
  const tapX = visibleRow?.cx ?? listRect.cx;
  const tapY = visibleRow?.cy ?? listRect.cy;

  ts += 100;
  rt.handlePointerDown(tapX, tapY, ts);
  const afterDownState = rt.getScrollState();
  ts += 20;
  rt.handlePointerUp(tapX, tapY, ts);
  rt.handleTap(tapX, tapY);

  const afterCoastTapState = rt.getScrollState();
  const velocityAfterArrest = afterCoastTapState.velocity;
  const offsetAfterArrest = afterCoastTapState.offset;
  const rowActivationsDuringCoastTap = rt.getState().rowActivationCount;
  const tapWhileCoastingArrestedScroll =
    !rt.isScrolling() &&
    afterDownState.settled &&
    afterDownState.velocity === 0 &&
    afterCoastTapState.settled &&
    velocityAfterArrest === 0;
  const tapWhileCoastingActivatedRow = rowActivationsDuringCoastTap > 0;

  // 3. Subsequent ticks must not drift the arrested offset
  for (let i = 0; i < postArrestFrames; i++) {
    rt.stepScroll(FRAME_MS);
  }
  const offsetAfterPostArrestTicks = rt.getScrollState().offset;
  const offsetDriftedAfterArrest = Math.abs(offsetAfterPostArrestTicks - offsetAfterArrest) > 0.01;

  // 4. Subsequent tap at rest activates the row once
  ts += 120;
  rt.handlePointerDown(tapX, tapY, ts);
  ts += 20;
  rt.handlePointerUp(tapX, tapY, ts);
  rt.handleTap(tapX, tapY);
  const rowActivationsAfterRestTap =
    rt.getState().rowActivationCount - rowActivationsDuringCoastTap;
  const tapAtRestActivatedRow = rowActivationsAfterRestTap === 1;

  // 5. Fling again and tap a sibling control outside c1-flatlist (c1-open-modal-btn)
  ts += 100;
  rt.handlePointerDown(flingX, startY, ts);
  ts += 16;
  rt.handlePointerMove(flingX, midY, ts);
  ts += 16;
  rt.handlePointerMove(flingX, endY, ts);
  ts += 16;
  rt.handlePointerUp(flingX, endY, ts);
  for (let i = 0; i < coastFrames; i++) {
    rt.stepScroll(FRAME_MS);
  }
  rt.handleTap(modalBtn.cx, modalBtn.cy);
  const afterSiblingScroll = rt.getScrollState();
  const siblingModalOpen = rt.getState().modalOpen;
  const siblingControlActivatedWithoutArrest =
    siblingModalOpen === true &&
    rt.isScrolling() &&
    !afterSiblingScroll.settled &&
    Math.abs(afterSiblingScroll.velocity) > 0;

  return evaluateOutcomeParity({
    runtime: 'openpeach-browser-runtime',
    label: 'OpenPeach browser-runtime (C1 Showcase FlatList)',
    coastingBeforeTap,
    tapWhileCoastingArrestedScroll,
    tapWhileCoastingActivatedRow,
    offsetDriftedAfterArrest,
    tapAtRestActivatedRow,
    siblingControlActivatedWithoutArrest,
    metrics: {
      velocityBeforeTap: round2(velocityBeforeTap),
      offsetBeforeTap: round2(offsetBeforeTap),
      offsetAfterArrest: round2(offsetAfterArrest),
      offsetAfterPostArrestTicks: round2(offsetAfterPostArrestTicks),
      velocityAfterArrest: round2(velocityAfterArrest),
      rowActivationsDuringCoastTap,
      rowActivationsAfterRestTap,
      siblingActivationsWhileCoasting: siblingModalOpen ? 1 : 0,
    },
  });
}

/**
 * Built-in real-iOS `UIScrollView` contract oracle (`ios-uiscrollview-contract`).
 *
 * Encodes Apple UIKit's `UIScrollView` deceleration + touch-interception contract:
 *   - While `isDecelerating == true`, touch-down inside the scroll view halts
 *     deceleration immediately (`velocity = 0`, `isDecelerating = false`) and
 *     suppresses subview control / `didSelectRowAt` activation.
 *   - Subsequent taps once settled deliver normally (1 activation).
 *   - Controls outside the scroll view activate immediately without arresting scroll.
 */
export function buildIosUiScrollViewContractOutcome(
  flingVelocity = 1600,
  coastFrames = 6,
  fallbackReason?: string
): CoastingTapOutcome {
  // UIScrollView.DecelerationRate.normal = 0.998 per millisecond
  const dtMs = coastFrames * FRAME_MS;
  const velocityBeforeTap = flingVelocity * Math.pow(0.998, dtMs);
  const offsetBeforeTap = ((flingVelocity - velocityBeforeTap) / -Math.log(0.998)) / 1000;

  const baseNote =
    'Headless UIKit UIScrollView contract oracle (UIScrollView.DecelerationRate.normal = 0.998/ms, touch-down arrests deceleration and suppresses row activation).';

  return evaluateOutcomeParity({
    runtime: 'ios-reference',
    label: 'iOS Reference (UIScrollView Contract Oracle)',
    coastingBeforeTap: true,
    tapWhileCoastingArrestedScroll: true,
    tapWhileCoastingActivatedRow: false,
    offsetDriftedAfterArrest: false,
    tapAtRestActivatedRow: true,
    siblingControlActivatedWithoutArrest: true,
    metrics: {
      velocityBeforeTap: round2(velocityBeforeTap),
      offsetBeforeTap: round2(offsetBeforeTap),
      offsetAfterArrest: round2(offsetBeforeTap),
      offsetAfterPostArrestTicks: round2(offsetBeforeTap),
      velocityAfterArrest: 0,
      rowActivationsDuringCoastTap: 0,
      rowActivationsAfterRestTap: 1,
      siblingActivationsWhileCoasting: 1,
    },
    notes: fallbackReason ? `${baseNote} Fallback from xcode-simctl: ${fallbackReason}` : baseNote,
  });
}

async function runReferenceIosProbe(
  flingVelocity: number,
  coastFrames: number,
  xcodeSimctl?: XcodeSimctlProbeConfig
): Promise<{
  referenceMode: ReferenceIosMode;
  outcome: CoastingTapOutcome;
  simulator?: { udid: string; name: string; runtime: string };
}> {
  let fallbackReason: string | undefined;
  if (xcodeSimctl?.probeCommand && xcodeSimctl.probeCommand.length > 0) {
    let sim: SimDevice | null = null;
    if (xcodeSimctl.udid) {
      sim = {
        udid: xcodeSimctl.udid,
        name: 'Configured iOS Simulator',
        state: 'Booted',
        runtime: 'iOS',
        isAvailable: true,
      };
    } else if (process.platform === 'darwin') {
      try {
        sim = discoverSimulator({ preferBooted: true });
      } catch {
        sim = null;
      }
    }

    if (!sim) {
      fallbackReason = 'no booted iOS simulator found';
    } else {
      const runner = xcodeSimctl.processRunner ?? defaultProcessRunner;
      const [cmd, ...args] = xcodeSimctl.probeCommand;
      const res = await runner.run(cmd!, args, {
        timeoutMs: xcodeSimctl.timeoutMs ?? 30_000,
        env: {
          OPENPEACH_SIM_UDID: sim.udid,
          ...(xcodeSimctl.bundleId ? { OPENPEACH_SIM_BUNDLE_ID: xcodeSimctl.bundleId } : {}),
        },
      });
      if (res.exitCode === 0 && res.stdout.trim().length > 0) {
        try {
          const parsed = JSON.parse(res.stdout.trim()) as Partial<CoastingTapOutcome>;
          const outcome = evaluateOutcomeParity({
            runtime: 'ios-reference',
            label: `Xcode iOS Simulator (${sim.name})`,
            coastingBeforeTap: Boolean(parsed.coastingBeforeTap),
            tapWhileCoastingArrestedScroll: Boolean(parsed.tapWhileCoastingArrestedScroll),
            tapWhileCoastingActivatedRow: Boolean(parsed.tapWhileCoastingActivatedRow),
            offsetDriftedAfterArrest: Boolean(parsed.offsetDriftedAfterArrest),
            tapAtRestActivatedRow: Boolean(parsed.tapAtRestActivatedRow),
            siblingControlActivatedWithoutArrest: Boolean(
              parsed.siblingControlActivatedWithoutArrest
            ),
            metrics: {
              velocityBeforeTap: parsed.metrics?.velocityBeforeTap ?? flingVelocity,
              offsetBeforeTap: parsed.metrics?.offsetBeforeTap ?? 0,
              offsetAfterArrest: parsed.metrics?.offsetAfterArrest ?? 0,
              offsetAfterPostArrestTicks: parsed.metrics?.offsetAfterPostArrestTicks ?? 0,
              velocityAfterArrest: parsed.metrics?.velocityAfterArrest ?? 0,
              rowActivationsDuringCoastTap: parsed.metrics?.rowActivationsDuringCoastTap ?? 0,
              rowActivationsAfterRestTap: parsed.metrics?.rowActivationsAfterRestTap ?? 1,
              siblingActivationsWhileCoasting: parsed.metrics?.siblingActivationsWhileCoasting ?? 1,
            },
            notes: `Live Xcode iOS Simulator probe executed via xcrun simctl / XCUITest on ${sim.udid}.`,
          });
          return {
            referenceMode: 'xcode-simctl',
            outcome,
            simulator: { udid: sim.udid, name: sim.name, runtime: sim.runtime },
          };
        } catch (err) {
          fallbackReason = `invalid JSON from probeCommand: ${err instanceof Error ? err.message : String(err)}`;
        }
      } else {
        fallbackReason = `probeCommand exited with code ${res.exitCode}`;
      }
    }

    if (xcodeSimctl.strictXcode && fallbackReason) {
      throw new Error(`runCoastingTapParityAB(strictXcode): ${fallbackReason}`);
    }
  }

  return {
    referenceMode: 'ios-uiscrollview-contract',
    outcome: buildIosUiScrollViewContractOutcome(flingVelocity, coastFrames, fallbackReason),
  };
}

/**
 * Runs the cross-runtime A/B coasting-tap interaction parity harness across
 * OpenPeach `FrameLoop`, OpenPeach `browser-runtime`, and the reference iOS
 * runtime (`xcode-simctl` or `ios-uiscrollview-contract`).
 */
export async function runCoastingTapParityAB(
  options: CoastingTapParityABOptions = {}
): Promise<CoastingTapParityABReport> {
  const flingVelocity = options.flingVelocity ?? 1600;
  const coastFrames = options.coastFrames ?? 6;
  const postArrestFrames = options.postArrestFrames ?? 10;

  const [frameLoop, browserRuntime, iosRef] = await Promise.all([
    Promise.resolve(runFrameLoopCoastingTapProbe(flingVelocity, coastFrames, postArrestFrames)),
    runBrowserRuntimeCoastingTapProbe(coastFrames, postArrestFrames),
    runReferenceIosProbe(flingVelocity, coastFrames, options.xcodeSimctl),
  ]);

  const mismatches: CoastingTapParityMismatch[] = [];
  const checkAgainstReference = (candidate: CoastingTapOutcome) => {
    for (const field of PARITY_FIELDS) {
      const expected = iosRef.outcome[field];
      const actual = candidate[field];
      if (actual !== expected) {
        mismatches.push({
          runtime: candidate.runtime,
          field,
          expected,
          actual,
        });
      }
    }
  };

  // Also ensure the reference itself satisfies the iOS UIScrollView contract
  for (const field of PARITY_FIELDS) {
    if (iosRef.outcome[field] !== EXPECTED_IOS_CONTRACT[field]) {
      mismatches.push({
        runtime: 'ios-reference',
        field,
        expected: EXPECTED_IOS_CONTRACT[field],
        actual: iosRef.outcome[field],
      });
    }
  }
  checkAgainstReference(frameLoop);
  checkAgainstReference(browserRuntime);

  const allPassed =
    mismatches.length === 0 &&
    frameLoop.parityPassed &&
    browserRuntime.parityPassed &&
    iosRef.outcome.parityPassed;

  const report: CoastingTapParityABReport = {
    scenario: COASTING_TAP_SCENARIO_ID,
    timestamp: new Date().toISOString(),
    referenceMode: iosRef.referenceMode,
    ...(iosRef.simulator ? { simulator: iosRef.simulator } : {}),
    allPassed,
    parityMatrix: {
      frameLoop,
      browserRuntime,
      iosReference: iosRef.outcome,
    },
    mismatches,
  };

  if (options.reportOutPath) {
    const dir = path.dirname(options.reportOutPath);
    mkdirSync(dir, { recursive: true });
    writeFileSync(options.reportOutPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  }

  return report;
}
