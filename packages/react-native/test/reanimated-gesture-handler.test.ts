/**
 * Todo 8 — [C1] react-native-reanimated Frame-Clock Engine &
 * react-native-gesture-handler Multi-Touch Builders
 *
 * Verifies:
 * 1. Deterministic FrameLoop-driven Reanimated animations (`withTiming`, `withSpring`,
 *    `withSequence`, `withDelay`, `withRepeat`, `useDerivedValue`, `useAnimatedStyle`,
 *    `interpolate`, `interpolateColor`, `Easing`, `runOnJS`, `runOnUI`) with true
 *    intermediate frame values at 16ms / 100ms / 300ms (zero setTimeout instant jumps).
 * 2. Happy path QA: Stepping `FrameLoop` across 20 frames (333ms) on a `withSpring(100)` +
 *    `rotate` animated card and simulating a 2-pointer Pinch spread from 100px to 200px,
 *    verifying `scale` reaches `~2.0` and `PresentationTransform` updates `SceneTree` every frame.
 * 3. Multi-touch Gesture Handler builders (`Tap`, `Pan`, `Pinch`, `Rotation`, `LongPress`, `Fling`)
 *    and combinators (`Simultaneous`, `Race`, `Exclusive`) + core `MultiTouchGestureTracker`.
 * 4. Failure path QA: `cancelAnimation(sharedValue)` mid-spring halts immediately at current
 *    value; dispatching `pointercancel` halts active gesture and fires `onFinalize` with `success: false`.
 * 5. Bundler & registry precedence: `react-native-reanimated` and `react-native-gesture-handler`
 *    resolve to real bridges with zero shadowing by `openpeach-rn-community-stub` and zero
 *    Node/Bun-only imports in browser target bundles.
 */
import { describe, test, expect, beforeEach, afterEach } from 'bun:test';
import React from 'react';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  FrameLoop,
  computeLayout,
  MultiTouchGestureTracker,
  type LayoutNode,
  type SceneNodeInput,
} from '../../core/src/index.ts';
import {
  bundleReactNativeApp,
  getImplementedBridgeEntry,
  type SceneNode,
} from '../src/index.ts';
import { createOpenPeachRoot } from '../src/reconciler.ts';
import Animated, {
  useSharedValue,
  useDerivedValue,
  useAnimatedStyle,
  withTiming,
  withSpring,
  withSequence,
  withDelay,
  withRepeat,
  cancelAnimation,
  interpolate,
  interpolateColor,
  Extrapolation,
  Easing,
  runOnJS,
  runOnUI,
  createAnimatedComponent,
  attachReanimatedFrameLoop,
  stepReanimatedClock,
  resetReanimatedEngine,
  type SharedValue,
} from '../src/bridges/reanimated.ts';
import {
  Gesture,
  GestureDetector,
  GestureHandlerRootView,
  Directions,
  State,
  createGestureRunner,
  dispatchGesturePointerEvent,
  type PinchGestureUpdateEvent,
  type RotationGestureUpdateEvent,
  type FlingGestureEvent,
  type PanGestureUpdateEvent,
  type TapGestureEvent,
  type LongPressEvent,
} from '../src/bridges/gesture-handler.ts';

const FRAME_MS = 1000 / 60; // ~16.6667ms

function findLayoutNodeByTestId(node: LayoutNode, testID: string): LayoutNode | null {
  if (node.testID === testID || node.id === testID) return node;
  for (const child of node.children) {
    const found = findLayoutNodeByTestId(child, testID);
    if (found) return found;
  }
  return null;
}

function findSceneNodeByTestId(node: SceneNode | null, testID: string): SceneNode | null {
  if (!node) return null;
  if (node.testID === testID || node.id === testID) return node;
  for (const child of node.children) {
    const found = findSceneNodeByTestId(child, testID);
    if (found) return found;
  }
  return null;
}

describe('Todo 8: Reanimated Frame-Clock Engine & Multi-Touch Gesture Handler', () => {
  beforeEach(() => {
    resetReanimatedEngine();
  });

  afterEach(() => {
    resetReanimatedEngine();
  });

  describe('1. Reanimated Frame-Clock Engine (Deterministic Intermediate Frames)', () => {
    test('withTiming produces true intermediate values at 16ms, 100ms, and 300ms (no instant jump)', () => {
      const progress = useSharedValue(0);
      const eased = useSharedValue(0);
      let completedCount = 0;
      let finishedFlag: boolean | undefined;

      progress.value = withTiming(
        300,
        { duration: 300, easing: Easing.linear },
        (finished) => {
          completedCount += 1;
          finishedFlag = finished;
        }
      );
      eased.value = withTiming(300, {
        duration: 300,
        easing: Easing.inOut(Easing.cubic),
      });

      // Must NOT jump to target immediately upon assignment
      expect(progress.value).toBe(0);
      expect(eased.value).toBe(0);
      expect(completedCount).toBe(0);

      // Step to 16ms
      stepReanimatedClock(16);
      expect(progress.value).toBeCloseTo(16, 4);
      expect(eased.value).toBeGreaterThan(0);
      expect(eased.value).toBeLessThan(progress.value); // ease-in-out starts slower than linear
      expect(completedCount).toBe(0);

      // Step +84ms -> 100ms elapsed
      stepReanimatedClock(84);
      expect(progress.value).toBeCloseTo(100, 4);
      expect(eased.value).toBeGreaterThan(10);
      expect(eased.value).toBeLessThan(100);
      expect(completedCount).toBe(0);

      // Step +200ms -> 300ms elapsed (settlement)
      stepReanimatedClock(200);
      expect(progress.value).toBe(300);
      expect(eased.value).toBe(300);
      expect(completedCount).toBe(1);
      expect(finishedFlag).toBe(true);
    });

    test('withSpring steps deterministically through intermediate values at 16ms, 100ms, and 300ms', () => {
      const x = useSharedValue(0);
      const samples: Array<{ tMs: number; val: number }> = [];

      x.value = withSpring(100, { mass: 1, stiffness: 120, damping: 14 });
      expect(x.value).toBe(0);

      let elapsed = 0;
      for (let i = 0; i < 80; i++) {
        stepReanimatedClock(16);
        elapsed += 16;
        if (elapsed === 16 || elapsed === 96 || elapsed === 304) {
          samples.push({ tMs: elapsed, val: x.value });
        }
      }

      const at16 = samples.find((s) => s.tMs === 16)!.val;
      const at96 = samples.find((s) => s.tMs === 96)!.val;
      const at304 = samples.find((s) => s.tMs === 304)!.val;

      // Strictly progressive spring motion (not jumped to 100 at 16ms)
      expect(at16).toBeGreaterThan(0);
      expect(at16).toBeLessThan(15);
      expect(at96).toBeGreaterThan(at16);
      expect(at96).toBeLessThan(95);
      expect(at304).toBeGreaterThan(at96);

      // After sufficient time (960ms), settles cleanly at target 100
      expect(x.value).toBeCloseTo(100, 1);
    });

    test('withSequence, withDelay, and withRepeat compose frame-accurately', () => {
      const v = useSharedValue(0);
      v.value = withDelay(
        50,
        withSequence(
          withTiming(100, { duration: 100, easing: Easing.linear }),
          withTiming(50, { duration: 100, easing: Easing.linear })
        )
      );

      // During delay (0..50ms), value stays at 0
      stepReanimatedClock(30);
      expect(v.value).toBe(0);

      // At 50ms delay completes; +50ms into first timing -> 50
      stepReanimatedClock(20);
      expect(v.value).toBe(0);
      stepReanimatedClock(50);
      expect(v.value).toBeCloseTo(50, 2);

      // +50ms -> finishes first timing at 100
      stepReanimatedClock(50);
      expect(v.value).toBeCloseTo(100, 2);

      // +50ms into second timing -> 75
      stepReanimatedClock(50);
      expect(v.value).toBeCloseTo(75, 2);

      // +50ms -> finishes at 50
      stepReanimatedClock(50);
      expect(v.value).toBe(50);

      // Test withRepeat (2 reps, reverse: true): 0 -> 100 -> 0
      const pulse = useSharedValue(0);
      pulse.value = withRepeat(
        withTiming(100, { duration: 100, easing: Easing.linear }),
        2,
        true
      );
      stepReanimatedClock(50);
      expect(pulse.value).toBeCloseTo(50, 2);
      stepReanimatedClock(50);
      expect(pulse.value).toBeCloseTo(100, 2);
      stepReanimatedClock(50);
      expect(pulse.value).toBeCloseTo(50, 2);
      stepReanimatedClock(50);
      expect(pulse.value).toBeCloseTo(0, 2);
    });

    test('useDerivedValue, interpolate, interpolateColor, runOnJS, and runOnUI work deterministically', () => {
      const progress = useSharedValue(0);
      const doubled = useDerivedValue(() => progress.value * 2);
      const mapped = useDerivedValue(() =>
        interpolate(progress.value, [0, 1], [10, 110], Extrapolation.CLAMP)
      );
      const color = useDerivedValue(() =>
        interpolateColor(progress.value, [0, 1], ['#000000', '#ffffff'])
      );

      expect(doubled.value).toBe(0);
      expect(mapped.value).toBe(10);
      expect(color.value).toBe('rgba(0, 0, 0, 1)');

      progress.value = withTiming(1, { duration: 200, easing: Easing.linear });
      stepReanimatedClock(100);
      expect(progress.value).toBeCloseTo(0.5, 4);
      expect(doubled.value).toBeCloseTo(1.0, 4);
      expect(mapped.value).toBeCloseTo(60, 2);
      expect(color.value).toBe('rgba(128, 128, 128, 1)');

      // Clamping beyond range
      expect(interpolate(2, [0, 1], [10, 110], Extrapolation.CLAMP)).toBe(110);
      expect(interpolate(2, [0, 1], [10, 110], Extrapolation.EXTEND)).toBe(210);
      expect(interpolate(-5, [0, 1], [10, 110], Extrapolation.IDENTITY)).toBe(-5);

      // runOnUI & runOnJS
      let jsReceived = 0;
      const onDone = runOnJS((n: number) => {
        jsReceived = n;
        return n * 3;
      });
      const worklet = runOnUI((a: number, b: number) => onDone(a + b));
      expect(worklet(4, 6)).toBe(30);
      expect(jsReceived).toBe(10);
    });

    test('adversarial malformed_input: NaN/Infinity/negative durations never poison SharedValue', () => {
      const sv = useSharedValue(10);
      sv.value = withTiming(Number.NaN, { duration: -50 });
      stepReanimatedClock(16);
      expect(Number.isFinite(sv.value)).toBe(true);

      sv.value = withSpring(Number.POSITIVE_INFINITY, { stiffness: -10, damping: 0 });
      stepReanimatedClock(16);
      expect(Number.isFinite(sv.value)).toBe(true);
    });
  });

  describe('2. Happy Path QA: FrameLoop + PresentationTransform + 2-Pointer Pinch Spread', () => {
    test('steps FrameLoop across 20 frames (333ms) on withSpring(100) + rotate card and 2-pointer Pinch 100px -> 200px', () => {
      const root = createOpenPeachRoot();
      let translateXRef!: SharedValue<number>;
      let rotateDegRef!: SharedValue<number>;
      let scaleRef!: SharedValue<number>;
      const pinchUpdates: PinchGestureUpdateEvent[] = [];

      const AnimatedCard = createAnimatedComponent(Animated.View);

      function CardScene() {
        const translateX = useSharedValue(0);
        const rotateDeg = useSharedValue(0);
        const scale = useSharedValue(1);
        translateXRef = translateX;
        rotateDegRef = rotateDeg;
        scaleRef = scale;

        const animatedStyle = useAnimatedStyle(() => ({
          opacity: interpolate(translateX.value, [0, 100], [0.5, 1], Extrapolation.CLAMP),
          transform: [
            { translateX: translateX.value },
            { rotate: `${rotateDeg.value}deg` },
            { scale: scale.value },
          ],
        }));

        const pinch = Gesture.Pinch()
          .onUpdate((e) => {
            pinchUpdates.push(e);
            scale.value = e.scale;
          });

        return React.createElement(
          GestureHandlerRootView,
          { testID: 'gesture-root', style: { width: 400, height: 400 } },
          React.createElement(
            GestureDetector,
            { gesture: pinch },
            React.createElement(AnimatedCard, {
              testID: 'animated-card',
              style: [{ width: 120, height: 120, backgroundColor: '#3b82f6' }, animatedStyle],
            })
          )
        );
      }

      root.render(React.createElement(CardScene));

      const loop = new FrameLoop({
        renderRoot: () => root.getSceneTree() as unknown as SceneNodeInput,
      });
      const detach = attachReanimatedFrameLoop(loop);

      // Kick off spring + rotation animations
      translateXRef.value = withSpring(100, { mass: 1, stiffness: 120, damping: 14 });
      rotateDegRef.value = withTiming(90, { duration: 300, easing: Easing.linear });

      const translateSamples: number[] = [];
      const rotateSamples: number[] = [];
      const opacitySamples: number[] = [];

      // Step FrameLoop across 20 frames (~333.3ms)
      for (let i = 0; i < 20; i++) {
        const frame = loop.step(FRAME_MS);
        const card = findLayoutNodeByTestId(frame.scene, 'animated-card');
        expect(card).not.toBeNull();
        expect(card!.presentationTransform).toBeDefined();
        translateSamples.push(card!.presentationTransform.translateX);
        rotateSamples.push(card!.presentationTransform.rotate);
        opacitySamples.push(card!.presentationTransform.opacity);
      }

      // Verify PresentationTransform updated monotonically across frames (not frozen or jumped)
      expect(translateSamples[0]!).toBeGreaterThan(0);
      expect(translateSamples[0]!).toBeLessThan(15); // frame 1 (~16.7ms)
      expect(translateSamples[5]!).toBeGreaterThan(translateSamples[0]!); // frame 6 (~100ms)
      expect(translateSamples[17]!).toBeGreaterThan(translateSamples[5]!); // frame 18 (~300ms)

      // Rotate reached 90deg = PI/2 radians by frame 18 (~300ms)
      expect(rotateSamples[0]!).toBeCloseTo(((90 * (FRAME_MS / 300)) * Math.PI) / 180, 2);
      expect(rotateSamples[5]!).toBeCloseTo(((90 * ((6 * FRAME_MS) / 300)) * Math.PI) / 180, 2);
      expect(rotateSamples[19]!).toBeCloseTo(Math.PI / 2, 3);

      // Opacity interpolated cleanly with translateX
      expect(opacitySamples[0]!).toBeGreaterThan(0.5);
      expect(opacitySamples[19]!).toBeGreaterThan(opacitySamples[0]!);

      // Now simulate 2-pointer Pinch spread from 100px distance to 200px distance on the card
      const cardNode = findSceneNodeByTestId(root.getSceneTree(), 'animated-card');
      expect(cardNode).not.toBeNull();
      expect(cardNode!.gesture).toBeDefined();

      // Pointer 1 at (150, 200), Pointer 2 at (250, 200) => initial distance = 100px
      dispatchGesturePointerEvent(cardNode!, {
        type: 'pointerdown',
        pointerId: 1,
        x: 150,
        y: 200,
        timestampMs: 400,
      });
      dispatchGesturePointerEvent(cardNode!, {
        type: 'pointerdown',
        pointerId: 2,
        x: 250,
        y: 200,
        timestampMs: 400,
      });

      // Spread smoothly across intermediate steps to (100, 200) and (300, 200) => distance = 200px
      dispatchGesturePointerEvent(cardNode!, {
        type: 'pointermove',
        pointerId: 1,
        x: 125,
        y: 200,
        timestampMs: 416,
      });
      dispatchGesturePointerEvent(cardNode!, {
        type: 'pointermove',
        pointerId: 2,
        x: 275,
        y: 200,
        timestampMs: 416,
      });
      const midFrame = loop.step(FRAME_MS);
      const midCard = findLayoutNodeByTestId(midFrame.scene, 'animated-card')!;
      expect(midCard.presentationTransform.scale).toBeCloseTo(1.5, 2);

      dispatchGesturePointerEvent(cardNode!, {
        type: 'pointermove',
        pointerId: 1,
        x: 100,
        y: 200,
        timestampMs: 432,
      });
      dispatchGesturePointerEvent(cardNode!, {
        type: 'pointermove',
        pointerId: 2,
        x: 300,
        y: 200,
        timestampMs: 432,
      });

      const finalFrame = loop.step(FRAME_MS);
      const finalCard = findLayoutNodeByTestId(finalFrame.scene, 'animated-card')!;

      expect(pinchUpdates.length).toBeGreaterThanOrEqual(2);
      expect(scaleRef.value).toBeCloseTo(2.0, 2);
      expect(finalCard.presentationTransform.scale).toBeCloseTo(2.0, 2);

      detach();
      root.unmount();
    });
  });

  describe('3. Multi-Touch Gesture Builders, Core Tracker & Combinators', () => {
    test('Core MultiTouchGestureTracker tracks Pinch scale, Rotation angle, and Fling velocity', () => {
      const pinchScales: number[] = [];
      const rotations: number[] = [];
      const flings: Array<{ dir: string; speed: number }> = [];

      const tracker = new MultiTouchGestureTracker(
        {
          onPinch: (e) => {
            if (e.state === 'changed') pinchScales.push(e.scale);
          },
          onRotation: (e) => {
            if (e.state === 'changed') rotations.push(e.rotation);
          },
          onFling: (e) => {
            if (e.state === 'recognized') {
              flings.push({ dir: e.direction, speed: Math.hypot(e.velocityX, e.velocityY) });
            }
          },
        },
        { flingMinVelocityPxPerSec: 300, flingMinDistancePx: 30 }
      );

      // 2-pointer simultaneous pinch (100px -> 200px) + 90deg clockwise rotation
      tracker.pointerDown(1, 100, 100, 0);
      tracker.pointerDown(2, 200, 100, 0);
      // Rotate around midpoint (150, 100) by +90deg and double distance (200px):
      // p1 -> (150, 0), p2 -> (150, 200)
      tracker.pointerMove(1, 150, 0, 50);
      tracker.pointerMove(2, 150, 200, 50);
      tracker.pointerUp(1, 150, 0, 60);
      tracker.pointerUp(2, 150, 200, 60);

      expect(pinchScales.length).toBeGreaterThanOrEqual(1);
      expect(pinchScales[pinchScales.length - 1]!).toBeCloseTo(2.0, 2);
      expect(rotations.length).toBeGreaterThanOrEqual(1);
      expect(Math.abs(rotations[rotations.length - 1]!)).toBeCloseTo(Math.PI / 2, 2);

      // Single-pointer fast swipe right -> Fling
      tracker.pointerDown(3, 20, 100, 100);
      tracker.pointerMove(3, 140, 102, 150);
      tracker.pointerUp(3, 160, 102, 160);

      expect(flings.length).toBe(1);
      expect(flings[0]!.dir).toBe('right');
      expect(flings[0]!.speed).toBeGreaterThan(300);
    });

    test('Gesture.Fling triggers on fast directional swipe and ignores slow drags', () => {
      const started: FlingGestureEvent[] = [];
      const ended: Array<{ e: FlingGestureEvent; success: boolean }> = [];

      const fling = Gesture.Fling()
        .direction(Directions.RIGHT)
        .onStart((e) => started.push(e))
        .onEnd((e, success) => ended.push({ e, success }));

      const runner = createGestureRunner(fling);

      // Slow drag (should NOT fire fling)
      runner.handlePointerEvent({ type: 'pointerdown', pointerId: 1, x: 0, y: 50, timestampMs: 0 });
      runner.handlePointerEvent({ type: 'pointermove', pointerId: 1, x: 20, y: 50, timestampMs: 500 });
      runner.handlePointerEvent({ type: 'pointerup', pointerId: 1, x: 25, y: 50, timestampMs: 800 });
      expect(started.length).toBe(0);

      // Fast swipe right (120px in 40ms => 3000 px/s)
      runner.handlePointerEvent({ type: 'pointerdown', pointerId: 2, x: 10, y: 50, timestampMs: 1000 });
      runner.handlePointerEvent({ type: 'pointermove', pointerId: 2, x: 130, y: 52, timestampMs: 1040 });
      runner.handlePointerEvent({ type: 'pointerup', pointerId: 2, x: 150, y: 52, timestampMs: 1050 });

      expect(started.length).toBe(1);
      expect(ended.length).toBe(1);
      expect(ended[0]!.success).toBe(true);
    });

    test('Gesture.Rotation, Gesture.Tap, Gesture.Pan, and Gesture.LongPress fire full lifecycles', () => {
      // Rotation
      const rotUpdates: RotationGestureUpdateEvent[] = [];
      const rotRunner = createGestureRunner(
        Gesture.Rotation().onUpdate((e) => rotUpdates.push(e))
      );
      rotRunner.handlePointerEvent({ type: 'pointerdown', pointerId: 1, x: 100, y: 100, timestampMs: 0 });
      rotRunner.handlePointerEvent({ type: 'pointerdown', pointerId: 2, x: 200, y: 100, timestampMs: 0 });
      rotRunner.handlePointerEvent({ type: 'pointermove', pointerId: 1, x: 150, y: 50, timestampMs: 32 });
      rotRunner.handlePointerEvent({ type: 'pointermove', pointerId: 2, x: 150, y: 150, timestampMs: 32 });
      rotRunner.handlePointerEvent({ type: 'pointerup', pointerId: 1, x: 150, y: 50, timestampMs: 48 });
      rotRunner.handlePointerEvent({ type: 'pointerup', pointerId: 2, x: 150, y: 150, timestampMs: 48 });
      expect(rotUpdates.length).toBeGreaterThanOrEqual(1);
      expect(Math.abs(rotUpdates[rotUpdates.length - 1]!.rotation)).toBeCloseTo(Math.PI / 2, 2);

      // Double Tap
      const taps: TapGestureEvent[] = [];
      const doubleTapRunner = createGestureRunner(
        Gesture.Tap()
          .numberOfTaps(2)
          .onEnd((e, success) => {
            if (success) taps.push(e);
          })
      );
      doubleTapRunner.handlePointerEvent({ type: 'pointerdown', pointerId: 1, x: 50, y: 50, timestampMs: 0 });
      doubleTapRunner.handlePointerEvent({ type: 'pointerup', pointerId: 1, x: 50, y: 50, timestampMs: 30 });
      expect(taps.length).toBe(0);
      doubleTapRunner.handlePointerEvent({ type: 'pointerdown', pointerId: 1, x: 52, y: 49, timestampMs: 120 });
      doubleTapRunner.handlePointerEvent({ type: 'pointerup', pointerId: 1, x: 52, y: 49, timestampMs: 150 });
      expect(taps.length).toBe(1);

      // Pan
      const panUpdates: PanGestureUpdateEvent[] = [];
      const panRunner = createGestureRunner(
        Gesture.Pan()
          .minDistance(5)
          .onUpdate((e) => panUpdates.push(e))
      );
      panRunner.handlePointerEvent({ type: 'pointerdown', pointerId: 1, x: 10, y: 10, timestampMs: 0 });
      panRunner.handlePointerEvent({ type: 'pointermove', pointerId: 1, x: 60, y: 35, timestampMs: 50 });
      panRunner.handlePointerEvent({ type: 'pointerup', pointerId: 1, x: 60, y: 35, timestampMs: 60 });
      expect(panUpdates.length).toBeGreaterThanOrEqual(1);
      expect(panUpdates[panUpdates.length - 1]!.translationX).toBe(50);
      expect(panUpdates[panUpdates.length - 1]!.translationY).toBe(25);

      // LongPress
      const longPressStarts: LongPressEvent[] = [];
      const lpRunner = createGestureRunner(
        Gesture.LongPress()
          .minDuration(400)
          .onStart((e) => longPressStarts.push(e))
      );
      lpRunner.handlePointerEvent({ type: 'pointerdown', pointerId: 1, x: 80, y: 80, timestampMs: 0 });
      lpRunner.tick(200);
      expect(longPressStarts.length).toBe(0);
      lpRunner.tick(420);
      expect(longPressStarts.length).toBe(1);
      expect(longPressStarts[0]!.duration).toBeGreaterThanOrEqual(400);
    });

    test('Gesture.Simultaneous and Gesture.Race resolve multi-gesture interactions cleanly', () => {
      // Simultaneous: Pinch + Rotation both update together
      let pinchFired = false;
      let rotFired = false;
      const simRunner = createGestureRunner(
        Gesture.Simultaneous(
          Gesture.Pinch().onUpdate(() => {
            pinchFired = true;
          }),
          Gesture.Rotation().onUpdate(() => {
            rotFired = true;
          })
        )
      );
      simRunner.handlePointerEvent({ type: 'pointerdown', pointerId: 1, x: 100, y: 100, timestampMs: 0 });
      simRunner.handlePointerEvent({ type: 'pointerdown', pointerId: 2, x: 200, y: 100, timestampMs: 0 });
      simRunner.handlePointerEvent({ type: 'pointermove', pointerId: 1, x: 150, y: 0, timestampMs: 32 });
      simRunner.handlePointerEvent({ type: 'pointermove', pointerId: 2, x: 150, y: 200, timestampMs: 32 });
      expect(pinchFired).toBe(true);
      expect(rotFired).toBe(true);

      // Race: Pan wins over LongPress when user drags; LongPress receives onFinalize(_, false)
      let panActivated = false;
      let longPressFinalizedSuccess: boolean | null = null;
      const raceRunner = createGestureRunner(
        Gesture.Race(
          Gesture.Pan()
            .minDistance(8)
            .onStart(() => {
              panActivated = true;
            }),
          Gesture.LongPress()
            .minDuration(500)
            .onFinalize((_e, success) => {
              longPressFinalizedSuccess = success;
            })
        )
      );
      raceRunner.handlePointerEvent({ type: 'pointerdown', pointerId: 1, x: 20, y: 20, timestampMs: 0 });
      raceRunner.handlePointerEvent({ type: 'pointermove', pointerId: 1, x: 60, y: 20, timestampMs: 32 });
      expect(panActivated).toBe(true);
      expect(longPressFinalizedSuccess).toBe(false);
    });
  });

  describe('4. Failure Path QA: cancelAnimation() mid-spring & pointercancel -> onFinalize(false)', () => {
    test('cancelAnimation(sharedValue) mid-spring halts immediately at current value', () => {
      const offset = useSharedValue(0);
      let callbackFinished: boolean | undefined;

      offset.value = withSpring(
        100,
        { mass: 1, stiffness: 120, damping: 14 },
        (finished) => {
          callbackFinished = finished;
        }
      );

      // Step 5 frames (~83ms) so the spring is mid-flight
      for (let i = 0; i < 5; i++) {
        stepReanimatedClock(FRAME_MS);
      }
      const frozenValue = offset.value;
      expect(frozenValue).toBeGreaterThan(5);
      expect(frozenValue).toBeLessThan(85);

      // Cancel mid-spring
      cancelAnimation(offset);
      expect(callbackFinished).toBe(false);
      expect(offset.value).toBe(frozenValue);

      // Subsequent frames must NOT advance the cancelled animation
      for (let i = 0; i < 20; i++) {
        stepReanimatedClock(FRAME_MS);
      }
      expect(offset.value).toBe(frozenValue);
    });

    test('pointercancel mid-gesture halts Pinch and Pan and fires onFinalize with success: false', () => {
      const pinchFinals: boolean[] = [];
      let pinchStarted = false;

      const pinch = Gesture.Pinch()
        .onStart(() => {
          pinchStarted = true;
        })
        .onFinalize((_e, success) => {
          pinchFinals.push(success);
        });

      const pinchRunner = createGestureRunner(pinch);
      pinchRunner.handlePointerEvent({ type: 'pointerdown', pointerId: 1, x: 100, y: 100, timestampMs: 0 });
      pinchRunner.handlePointerEvent({ type: 'pointerdown', pointerId: 2, x: 200, y: 100, timestampMs: 0 });
      pinchRunner.handlePointerEvent({ type: 'pointermove', pointerId: 1, x: 80, y: 100, timestampMs: 16 });
      expect(pinchStarted).toBe(true);
      expect(pinchRunner.getState()).toBe(State.ACTIVE);

      // Dispatch cancelled pointer event
      pinchRunner.handlePointerEvent({ type: 'pointercancel', pointerId: 1, x: 80, y: 100, timestampMs: 32 });
      expect(pinchRunner.getState()).toBe(State.CANCELLED);
      expect(pinchFinals).toEqual([false]);

      // Also verify Pan on pointercancel
      const panFinals: boolean[] = [];
      const panRunner = createGestureRunner(
        Gesture.Pan()
          .minDistance(5)
          .onFinalize((_e, success) => panFinals.push(success))
      );
      panRunner.handlePointerEvent({ type: 'pointerdown', pointerId: 5, x: 10, y: 10, timestampMs: 0 });
      panRunner.handlePointerEvent({ type: 'pointermove', pointerId: 5, x: 40, y: 10, timestampMs: 16 });
      expect(panRunner.getState()).toBe(State.ACTIVE);

      panRunner.handlePointerEvent({ type: 'pointercancel', pointerId: 5, x: 40, y: 10, timestampMs: 32 });
      expect(panRunner.getState()).toBe(State.CANCELLED);
      expect(panFinals).toEqual([false]);
    });
  });

  describe('5. Registry Precedence & Browser-Safe Bundling', () => {
    test('registry marks react-native-reanimated and react-native-gesture-handler as implemented', () => {
      const reanimEntry = getImplementedBridgeEntry('react-native-reanimated');
      const ghEntry = getImplementedBridgeEntry('react-native-gesture-handler');

      expect(reanimEntry).toBeDefined();
      expect(reanimEntry!.status).toBe('implemented');
      expect(reanimEntry!.entrypoint).toContain('bridges/reanimated.ts');

      expect(ghEntry).toBeDefined();
      expect(ghEntry!.status).toBe('implemented');
      expect(ghEntry!.entrypoint).toContain('bridges/gesture-handler.ts');
    });

    test('bundler resolves react-native-reanimated and react-native-gesture-handler to real bridges without community stub shadowing', async () => {
      const dir = mkdtempSync(join(tmpdir(), 'openpeach-reanim-gh-'));
      try {
        const entryPath = join(dir, 'App.tsx');
        writeFileSync(
          entryPath,
          `
import React from 'react';
import Animated, { useSharedValue, withSpring, useAnimatedStyle } from 'react-native-reanimated';
import { Gesture, GestureDetector, GestureHandlerRootView } from 'react-native-gesture-handler';

export function TestApp() {
  const s = useSharedValue(1);
  const style = useAnimatedStyle(() => ({ transform: [{ scale: s.value }] }));
  const pinch = Gesture.Pinch().onUpdate((e) => { s.value = withSpring(e.scale); });
  return React.createElement(
    GestureHandlerRootView,
    null,
    React.createElement(GestureDetector, { gesture: pinch }, React.createElement(Animated.View, { style }))
  );
}
export default TestApp;
`
        );

        const result = await bundleReactNativeApp({
          entryPath,
        });

        expect(result.code.length).toBeGreaterThan(0);
        // Must NOT emit community stub diagnostics for either library
        const stubDiags = result.diagnostics.filter(
          (d) =>
            d.specifier === 'react-native-reanimated' ||
            d.specifier === 'react-native-gesture-handler'
        );
        expect(stubDiags).toEqual([]);
        // Browser bundle must contain zero Node/Bun-only runtime imports
        expect(result.code).not.toContain('node:fs');
        expect(result.code).not.toContain('bun:ffi');
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  });
});
