/**
 * Wave 2 Task 6 — Reanimated Declarative Compositor Compilation &
 * Dedicated Bun Worker + SharedArrayBuffer Worklet Runtime
 *
 * Verifies:
 * 1. Declarative Reanimated `useSharedValue`, `useAnimatedStyle`, `withSpring`,
 *    `withTiming`, `withDecay`, `interpolate`, and derived values compile into
 *    `native/compositor/` `OP_CODE_ADD_ANIMATION` / `OP_CODE_REMOVE_ANIMATION`
 *    curves and compositor-side shared-value bindings.
 * 2. Arbitrary JS worklet closures execute off the main React thread in a
 *    dedicated Bun `Worker` writing into a lock-free `SharedArrayBuffer` polled
 *    directly by `native/compositor/` at 120Hz.
 * 3. Zero main-thread React `setTick` re-renders (`reactRenderCount === 1`)
 *    across 120 frames while compositor frame pacing remains `p95 <= 8.33 ms`.
 * 4. Edge path: throwing worklet is caught cleanly without crashing Worker or
 *    compositor, and `cancelAnimation(sv)` halts at the exact current
 *    `presentation()` value.
 */

import { describe, test, expect, beforeEach, afterEach } from 'bun:test';
import React from 'react';
import {
  encodeCommit,
  OP_FIELD,
  OP_KIND,
  OP_VT,
} from '../../core/src/scene-commit-format.ts';
import {
  NativeCompositorSession,
  isNativeCompositorAvailable,
} from '../../core/src/compositor-ffi.ts';
import { FrameLoop, type SceneNodeInput } from '../../core/src/index.ts';
import { createFabricRoot as createOpenPeachRoot } from '../src/fabric-renderer.ts';
import Animated, {
  useSharedValue,
  useDerivedValue,
  useAnimatedStyle,
  withSpring,
  withTiming,
  withDecay,
  cancelAnimation,
  interpolate,
  Extrapolation,
  Easing,
  createAnimatedComponent,
  attachReanimatedFrameLoop,
  resetReanimatedEngine,
  type SharedValue,
} from '../src/runtime/reanimated.ts';
import { ReanimatedWorkletRuntime } from '../src/reanimated-worklet-runtime.ts';
import { ReanimatedCompositorGraph } from '../src/reanimated-compositor-graph.ts';

const FRAME_120HZ_SEC = 1 / 120;
const FRAME_120HZ_MS = 1000 / 120;

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx]!;
}

function createInitialSceneCommit(): Uint8Array {
  return encodeCommit({
    sequence: 1,
    ops: [
      { op: 'create', id: 1, kind: OP_KIND.ROOT },
      {
        op: 'setLayer',
        id: 1,
        fields: [
          { field: OP_FIELD.BOUNDS.id, value: { type: OP_VT.RECT, value: [0, 0, 390, 844] } },
          { field: OP_FIELD.POSITION.id, value: { type: OP_VT.VEC2, value: [195, 422] } },
          { field: OP_FIELD.BACKGROUND_COLOR.id, value: { type: OP_VT.COLOR, value: [0.08, 0.08, 0.1, 1] } },
        ],
      },
      { op: 'create', id: 2, kind: OP_KIND.LAYER },
      {
        op: 'setLayer',
        id: 2,
        fields: [
          { field: OP_FIELD.BOUNDS.id, value: { type: OP_VT.RECT, value: [0, 0, 120, 120] } },
          { field: OP_FIELD.POSITION.id, value: { type: OP_VT.VEC2, value: [100, 200] } },
          { field: OP_FIELD.BACKGROUND_COLOR.id, value: { type: OP_VT.COLOR, value: [0.23, 0.51, 0.96, 1] } },
          { field: OP_FIELD.CORNER_RADIUS.id, value: { type: OP_VT.F64, value: 16 } },
          { field: OP_FIELD.OPACITY.id, value: { type: OP_VT.F64, value: 1.0 } },
        ],
      },
      { op: 'insert', parent: 1, id: 2, index: 0 },
      { op: 'create', id: 3, kind: OP_KIND.LAYER },
      {
        op: 'setLayer',
        id: 3,
        fields: [
          { field: OP_FIELD.BOUNDS.id, value: { type: OP_VT.RECT, value: [0, 0, 100, 100] } },
          { field: OP_FIELD.POSITION.id, value: { type: OP_VT.VEC2, value: [200, 420] } },
          { field: OP_FIELD.BACKGROUND_COLOR.id, value: { type: OP_VT.COLOR, value: [0.95, 0.4, 0.25, 1] } },
          { field: OP_FIELD.CORNER_RADIUS.id, value: { type: OP_VT.F64, value: 12 } },
          { field: OP_FIELD.OPACITY.id, value: { type: OP_VT.F64, value: 1.0 } },
        ],
      },
      { op: 'insert', parent: 1, id: 3, index: 1 },
    ],
  });
}

describe('Wave 2 Task 6: Reanimated Compositor Graph + Bun Worker SharedArrayBuffer UI-Thread Runtime', () => {
  beforeEach(() => {
    resetReanimatedEngine();
  });

  afterEach(() => {
    resetReanimatedEngine();
  });

  test('120-frame withSpring + useAnimatedStyle + custom JS worklet runs with reactRenderCount === 1 and p95 <= 8.33 ms', async () => {
    expect(isNativeCompositorAvailable()).toBe(true);

    const session = new NativeCompositorSession({
      width: 390,
      height: 844,
      scale: 1,
      backend: 'auto',
    });
    const runtime = new ReanimatedWorkletRuntime(64);
    const graph = new ReanimatedCompositorGraph(session, runtime);
    const root = createOpenPeachRoot();

    let reactRenderCount = 0;
    let springXRef!: SharedValue<number>;
    const AnimatedCard = createAnimatedComponent(Animated.View);

    function AnimatedWorkletScene() {
      reactRenderCount += 1;
      const springX = useSharedValue(0);
      springXRef = springX;
      const derivedOpacity = useDerivedValue(() =>
        interpolate(springX.value, [0, 160], [0.4, 1.0], Extrapolation.CLAMP)
      );

      const animatedStyle = useAnimatedStyle(() => ({
        opacity: derivedOpacity.value,
        transform: [{ translateX: springX.value }],
      }));

      return React.createElement(AnimatedCard, {
        testID: 'uithread-card',
        style: [{ width: 120, height: 120, backgroundColor: '#3b82f6' }, animatedStyle],
      });
    }

    let detachLoop: (() => void) | null = null;

    try {
      // 1. Mount React component once (initial render only)
      root.render(React.createElement(AnimatedWorkletScene));
      expect(reactRenderCount).toBe(1);

      const loop = new FrameLoop({
        renderRoot: () => root.getSceneTree() as unknown as SceneNodeInput,
      });
      detachLoop = attachReanimatedFrameLoop(loop);

      // 2. Initialize native compositor scene
      session.commitAndRender(createInitialSceneCommit(), 0);

      // 3. Bind declarative withSpring -> OP_CODE_ADD_ANIMATION on layer 2 (translateX)
      graph.setFrameTimeSec(0);
      graph.bindDeclarativeSharedValue({
        sv: springXRef,
        layerId: 2,
        property: 'translateX',
        key: 'spring-tx',
      });

      // 4. Allocate SAB slots and register custom JS worklet in dedicated Bun Worker
      //    computing custom non-linear transform (translateY wave) + opacity on layer 3
      const waveYSlot = runtime.allocateSlot(0);
      const waveOpacitySlot = runtime.allocateSlot(0.25);

      const workletId = await runtime.registerWorklet(
        (ctx: { frameTimeSec: number; interpolate: typeof interpolate }) => {
          const t = ctx.frameTimeSec;
          const waveY = Math.sin(t * Math.PI * 2) * 48 + t * 40;
          const opacity = ctx.interpolate(t, [0, 1], [0.25, 1.0], 'clamp');
          return [waveY, opacity];
        },
        {
          id: 'custom-wave-worklet',
          outputSlots: [waveYSlot, waveOpacitySlot],
        }
      );

      graph.bindWorkletSlot({
        slotIndex: waveYSlot,
        layerId: 3,
        property: 'translateY',
      });
      graph.bindWorkletSlot({
        slotIndex: waveOpacitySlot,
        layerId: 3,
        property: 'opacity',
      });

      // 5. Kick off declarative withSpring(160) on layer 2
      springXRef.value = withSpring(160, { mass: 1, stiffness: 140, damping: 14 });

      const frameMsSamples: number[] = [];
      const springTranslateXSamples: number[] = [];
      const workletTranslateYSamples: number[] = [];
      const workletOpacitySamples: number[] = [];

      // 6. Step 120 frames at 120Hz (1.0 second)
      for (let i = 1; i <= 120; i++) {
        const tSec = i * FRAME_120HZ_SEC;
        graph.setFrameTimeSec(tSec);

        // Execute arbitrary JS worklet off main React thread in Bun Worker -> SAB
        const wRes = await runtime.stepWorklet(workletId, {
          frameTimeSec: tSec,
          dtMs: FRAME_120HZ_MS,
          frameIndex: i,
        });
        expect(wRes.ok).toBe(true);

        // Also advance legacy FrameLoop to prove React component never re-renders
        loop.step(FRAME_120HZ_MS);

        // Tick native Skia compositor (polls SAB lock-free + evaluates OP_ANIM_SPRING)
        session.tickAndRender(tSec);
        const stats = session.getStats();
        frameMsSamples.push(stats.lastFrameMs);

        const pres2 = session.getPresentationLayer(2, tSec);
        const pres3 = session.getPresentationLayer(3, tSec);
        springTranslateXSamples.push(pres2.transform[12]!);
        workletTranslateYSamples.push(pres3.transform[13]!);
        workletOpacitySamples.push(pres3.opacity);
      }

      // Assertions:
      // Zero main-thread React setTick re-renders!
      expect(reactRenderCount).toBe(1);

      // Smooth 120Hz progression on declarative spring layer
      expect(springTranslateXSamples[0]!).toBeGreaterThan(0);
      expect(springTranslateXSamples[0]!).toBeLessThan(20);
      expect(springTranslateXSamples[29]!).toBeGreaterThan(springTranslateXSamples[0]!);
      expect(springTranslateXSamples[119]!).toBeCloseTo(160, 0);

      // Smooth 120Hz progression from Bun Worker SAB worklet on layer 3
      expect(workletOpacitySamples[0]!).toBeGreaterThan(0.25);
      expect(workletOpacitySamples[59]!).toBeCloseTo(0.625, 2);
      expect(workletOpacitySamples[119]!).toBeCloseTo(1.0, 2);
      expect(Math.max(...workletTranslateYSamples)).toBeGreaterThan(40);
      expect(runtime.getWriteCount()).toBeGreaterThanOrEqual(120);

      // Compositor 120Hz frame pacing p95 <= 8.33 ms
      const p95Ms = percentile(frameMsSamples, 95);
      expect(p95Ms).toBeLessThanOrEqual(8.33);
    } finally {
      detachLoop?.();
      root.unmount();
      graph.dispose();
      await runtime.dispose();
      session.destroy();
    }
  });

  test('declarative withTiming, withDecay, and interpolate compile cleanly to native/compositor', () => {
    expect(isNativeCompositorAvailable()).toBe(true);

    const session = new NativeCompositorSession({
      width: 390,
      height: 844,
      scale: 1,
      backend: 'auto',
    });
    const graph = new ReanimatedCompositorGraph(session);

    try {
      session.commitAndRender(createInitialSceneCommit(), 0);

      const timingSv = useSharedValue(0);
      const decaySv = useSharedValue(0);

      graph.setFrameTimeSec(0);
      graph.bindDeclarativeSharedValue({
        sv: timingSv,
        layerId: 2,
        property: 'opacity',
        key: 'timing-opacity',
        mapping: {
          kind: 'interpolate',
          inputRange: [0, 1],
          outputRange: [0.2, 1.0],
          extrapolate: Extrapolation.CLAMP,
        },
      });
      graph.bindDeclarativeSharedValue({
        sv: decaySv,
        layerId: 3,
        property: 'translateX',
        key: 'decay-tx',
      });

      timingSv.value = withTiming(1, { duration: 400, easing: Easing.linear });
      decaySv.value = withDecay({ velocity: 600, deceleration: 0.996, clamp: [0, 180] });

      session.tickAndRender(0.2);
      const midTiming = session.getPresentationLayer(2, 0.2);
      const midDecay = session.getPresentationLayer(3, 0.2);
      expect(midTiming.opacity).toBeCloseTo(0.6, 1);
      expect(midDecay.transform[12]!).toBeGreaterThan(40);
      expect(midDecay.transform[12]!).toBeLessThanOrEqual(180);

      session.tickAndRender(1.0);
      const endTiming = session.getPresentationLayer(2, 1.0);
      const endDecay = session.getPresentationLayer(3, 1.0);
      expect(endTiming.opacity).toBeCloseTo(1.0, 2);
      expect(endDecay.transform[12]!).toBeGreaterThan(midDecay.transform[12]!);
      expect(endDecay.transform[12]!).toBeLessThanOrEqual(180);
    } finally {
      graph.dispose();
      session.destroy();
    }
  });

  test('edge path: throwing worklet is caught cleanly without crashing Worker/compositor, and cancelAnimation halts at exact presentation() value', async () => {
    expect(isNativeCompositorAvailable()).toBe(true);

    const session = new NativeCompositorSession({
      width: 390,
      height: 844,
      scale: 1,
      backend: 'auto',
    });
    const runtime = new ReanimatedWorkletRuntime(64);
    const graph = new ReanimatedCompositorGraph(session, runtime);

    try {
      session.commitAndRender(createInitialSceneCommit(), 0);

      // Part A: Throwing worklet inside Bun Worker
      const safeSlot = runtime.allocateSlot(0.5);
      const badWorkletId = await runtime.registerWorklet(
        () => {
          throw new Error('intentional_worklet_crash_test');
        },
        { id: 'throwing-worklet', outputSlots: [safeSlot] }
      );
      const goodWorkletId = await runtime.registerWorklet(
        (ctx: { frameTimeSec: number }) => 0.5 + ctx.frameTimeSec * 0.25,
        { id: 'healthy-worklet', outputSlots: [safeSlot] }
      );

      graph.bindWorkletSlot({
        slotIndex: safeSlot,
        layerId: 3,
        property: 'opacity',
      });

      const errRes = await runtime.stepWorklet(badWorkletId, {
        frameTimeSec: 0.1,
        dtMs: FRAME_120HZ_MS,
        frameIndex: 1,
      });
      expect(errRes.ok).toBe(false);
      expect(errRes.error).toContain('intentional_worklet_crash_test');
      expect(runtime.getErrors().length).toBeGreaterThanOrEqual(1);

      // Worker MUST remain alive and healthy after catching the worklet exception
      expect(await runtime.ping()).toBe(true);

      const recovered = await runtime.stepWorklet(goodWorkletId, {
        frameTimeSec: 1.0,
        dtMs: FRAME_120HZ_MS,
        frameIndex: 2,
      });
      expect(recovered.ok).toBe(true);
      session.tickAndRender(1.0);
      const recoveredPres = session.getPresentationLayer(3, 1.0);
      expect(recoveredPres.opacity).toBeCloseTo(0.75, 3);

      // Part B: cancelAnimation(sv) halts at exact current presentation() value
      const sv = useSharedValue(0);
      graph.setFrameTimeSec(0);
      graph.bindDeclarativeSharedValue({
        sv,
        layerId: 2,
        property: 'translateX',
        key: 'cancel-spring-tx',
      });

      sv.value = withSpring(200, { mass: 1, stiffness: 100, damping: 12 });

      // Advance 20 frames at 120Hz (mid-flight)
      let cancelTimeSec = 0;
      for (let i = 1; i <= 20; i++) {
        cancelTimeSec = i * FRAME_120HZ_SEC;
        graph.setFrameTimeSec(cancelTimeSec);
        session.tickAndRender(cancelTimeSec);
      }

      const presAtCancel = session.getPresentationLayer(2, cancelTimeSec);
      const expectedFrozenX = presAtCancel.transform[12]!;
      expect(expectedFrozenX).toBeGreaterThan(20);
      expect(expectedFrozenX).toBeLessThan(180);

      // Cancel mid-flight
      cancelAnimation(sv);

      // SharedValue and compositor presentation MUST match exact frozen value
      expect(sv.value).toBeCloseTo(expectedFrozenX, 5);

      // Advance 30 more frames — layer must stay frozen at exact presentation() value
      for (let i = 21; i <= 50; i++) {
        const tSec = i * FRAME_120HZ_SEC;
        graph.setFrameTimeSec(tSec);
        session.tickAndRender(tSec);
        const presAfter = session.getPresentationLayer(2, tSec);
        expect(presAfter.transform[12]!).toBeCloseTo(expectedFrozenX, 5);
      }
    } finally {
      graph.dispose();
      await runtime.dispose();
      session.destroy();
    }
  });
});
