import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import React from 'react';
import {
  Animated,
  Easing,
  InteractionManager,
  createManualFrameDriver,
  setAnimationFrameDriver,
  type AnimationFrameDriver,
  type ManualFrameDriver,
} from '../src/index.ts';
import { createFabricRoot as createOpenPeachRoot } from '../src/fabric-renderer.ts';
import type { SceneNode } from '../src/index.ts';

// Every expectation below is RN 0.70 Animated arithmetic (Libraries/Animated) evaluated on a manual
// clock of 10 ms frames, so each value is exact and no test waits on wall time.
const FRAME_MS = 10;
// The host view an `<Animated.View>` element wraps.
const AnimatedHostView = Animated.createAnimatedComponent('View');

let driver: ManualFrameDriver;
let previousDriver: AnimationFrameDriver;

beforeEach(() => {
  driver = createManualFrameDriver({ startTimeMs: 1000, frameMs: FRAME_MS });
  previousDriver = setAnimationFrameDriver(driver);
});

afterEach(() => {
  // Run every animation a test left going to its end, so none keeps an InteractionManager handle open.
  expect(driver.runUntilIdle({ maxFrames: 5000 }).idle).toBe(true);
  setAnimationFrameDriver(previousDriver);
});

const value = (node: { __getValue(): unknown }) => node.__getValue() as number;

/** Damped harmonic oscillator of SpringAnimation.onUpdate, released at rest from x0 away. */
function springPosition(t: number, from: number, to: number, stiffness: number, damping: number, mass: number) {
  const zeta = damping / (2 * Math.sqrt(stiffness * mass));
  const omega0 = Math.sqrt(stiffness / mass);
  const x0 = to - from;
  if (zeta < 1) {
    const omega1 = omega0 * Math.sqrt(1 - zeta * zeta);
    const envelope = Math.exp(-zeta * omega0 * t);
    return to - envelope * (((zeta * omega0 * x0) / omega1) * Math.sin(omega1 * t) + x0 * Math.cos(omega1 * t));
  }
  return to - Math.exp(-omega0 * t) * (x0 + omega0 * x0 * t);
}

/** SpringConfig.fromBouncinessAndSpeed (Libraries/Animated/SpringConfig.js). */
function springFromBouncinessAndSpeed(bounciness: number, speed: number) {
  const normalize = (v: number, start: number, end: number) => (v - start) / (end - start);
  const projectNormal = (n: number, start: number, end: number) => start + n * (end - start);
  const linear = (t: number, start: number, end: number) => t * end + (1 - t) * start;
  const quadraticOut = (t: number, start: number, end: number) => linear(2 * t - t * t, start, end);
  const b3Friction1 = (x: number) => 0.0007 * x ** 3 - 0.031 * x ** 2 + 0.64 * x + 1.28;
  const b3Friction2 = (x: number) => 0.000044 * x ** 3 - 0.006 * x ** 2 + 0.36 * x + 2;
  const b3Friction3 = (x: number) => 0.00000045 * x ** 3 - 0.000332 * x ** 2 + 0.1078 * x + 5.84;
  const b3Nobounce = (tension: number) =>
    tension <= 18 ? b3Friction1(tension) : tension <= 44 ? b3Friction2(tension) : b3Friction3(tension);
  const b = projectNormal(normalize(bounciness / 1.7, 0, 20), 0, 0.8);
  const bouncyTension = projectNormal(normalize(speed / 1.7, 0, 20), 0.5, 200);
  const bouncyFriction = quadraticOut(b, b3Nobounce(bouncyTension), 0.01);
  return { stiffness: (bouncyTension - 30) * 3.62 + 194, damping: (bouncyFriction - 8) * 3 + 25 };
}

describe('Animated (RN 0.70 semantics on a manual frame driver)', () => {
  test('timing follows its easing at each frame and finishes exactly on toValue', () => {
    const v = new Animated.Value(0);
    let result: { finished: boolean } | undefined;
    Animated.timing(v, { toValue: 100, duration: 100, easing: Easing.quad, useNativeDriver: false }).start((r) => {
      result = r;
    });
    for (let frame = 1; frame <= 9; frame++) {
      driver.advanceFrame();
      expect(value(v)).toBeCloseTo(100 * ((frame * FRAME_MS) / 100) ** 2, 10);
    }
    expect(result).toBeUndefined();
    driver.advanceFrame();
    expect(value(v)).toBe(100);
    expect(result).toEqual({ finished: true });
    expect(driver.hasPendingWork()).toBe(false);
  });

  test('timing waits out its delay, and stop() ends it with finished: false', () => {
    const v = new Animated.Value(0);
    let result: { finished: boolean } | undefined;
    const anim = Animated.timing(v, { toValue: 10, duration: 100, delay: 30, easing: Easing.linear, useNativeDriver: false });
    anim.start((r) => {
      result = r;
    });
    driver.advance(30);
    // The delay timeout fires at 30 ms and starts the clock there.
    expect(value(v)).toBe(0);
    driver.advanceFrame();
    expect(value(v)).toBeCloseTo(1, 10);
    anim.stop();
    expect(result).toEqual({ finished: false });
    driver.advanceFrame();
    expect(value(v)).toBeCloseTo(1, 10);
  });

  test('spring matches the analytic damped oscillator frame by frame', () => {
    const v = new Animated.Value(0);
    Animated.spring(v, { toValue: 1, stiffness: 100, damping: 10, mass: 1, useNativeDriver: false }).start();
    for (let frame = 1; frame <= 6; frame++) {
      driver.advanceFrame();
      expect(value(v)).toBeCloseTo(springPosition((frame * FRAME_MS) / 1000, 0, 1, 100, 10, 1), 10);
    }
    expect(driver.runUntilIdle({ maxFrames: 1000 }).idle).toBe(true);
    expect(value(v)).toBe(1);
  });

  test('spring origami (tension/friction) and bounciness/speed configs convert as SpringConfig does', () => {
    const origami = new Animated.Value(0);
    const bouncy = new Animated.Value(0);
    // Animated.spring's defaults are tension 40, friction 7.
    Animated.spring(origami, { toValue: 1, useNativeDriver: false }).start();
    Animated.spring(bouncy, { toValue: 1, bounciness: 12, speed: 8, useNativeDriver: false }).start();
    const origamiStiffness = (40 - 30) * 3.62 + 194;
    const origamiDamping = (7 - 8) * 3 + 25;
    const fromBounciness = springFromBouncinessAndSpeed(12, 8);
    for (let frame = 1; frame <= 5; frame++) {
      driver.advanceFrame();
      const t = (frame * FRAME_MS) / 1000;
      expect(value(origami)).toBeCloseTo(springPosition(t, 0, 1, origamiStiffness, origamiDamping, 1), 10);
      expect(value(bouncy)).toBeCloseTo(
        springPosition(t, 0, 1, fromBounciness.stiffness, fromBounciness.damping, 1),
        10
      );
    }
  });

  test('decay follows v0 / (1 - k) * (1 - e^(-(1 - k) t)) until it moves less than 0.1 per frame', () => {
    const v = new Animated.Value(0);
    let result: { finished: boolean } | undefined;
    Animated.decay(v, { velocity: 1, deceleration: 0.997, useNativeDriver: false }).start((r) => {
      result = r;
    });
    for (let frame = 1; frame <= 4; frame++) {
      driver.advanceFrame();
      const t = frame * FRAME_MS;
      expect(value(v)).toBeCloseTo((1 / (1 - 0.997)) * (1 - Math.exp(-(1 - 0.997) * t)), 10);
    }
    expect(driver.runUntilIdle({ maxFrames: 5000 }).idle).toBe(true);
    expect(result).toEqual({ finished: true });
    expect(value(v)).toBeLessThan(1 / (1 - 0.997));
  });

  test('sequence runs one after another; parallel stops together; stagger offsets starts', () => {
    const a = new Animated.Value(0);
    const b = new Animated.Value(0);
    const linear = (node: InstanceType<typeof Animated.Value>, toValue: number) =>
      Animated.timing(node, { toValue, duration: 20, easing: Easing.linear, useNativeDriver: false });

    Animated.sequence([linear(a, 1), linear(b, 1)]).start();
    driver.advanceFrame();
    expect([value(a), value(b)]).toEqual([0.5, 0]);
    driver.advanceFrame();
    expect([value(a), value(b)]).toEqual([1, 0]);
    driver.advanceFrame();
    expect(value(b)).toBeCloseTo(0.5, 10);

    const c = new Animated.Value(0);
    const d = new Animated.Value(0);
    let parallelResult: { finished: boolean } | undefined;
    const first = linear(c, 1);
    Animated.parallel([first, Animated.timing(d, { toValue: 1, duration: 100, easing: Easing.linear, useNativeDriver: false })]).start(
      (r) => {
        parallelResult = r;
      }
    );
    driver.advanceFrame();
    first.stop();
    expect(parallelResult).toEqual({ finished: false });
    const dAtStop = value(d);
    driver.advanceFrame();
    expect(value(d)).toBe(dAtStop);

    const e = new Animated.Value(0);
    const f = new Animated.Value(0);
    Animated.stagger(20, [linear(e, 1), linear(f, 1)]).start();
    driver.advance(20);
    expect(value(e)).toBe(1);
    expect(value(f)).toBe(0);
    driver.advanceFrame();
    expect(value(f)).toBeCloseTo(0.5, 10);
  });

  test('loop resets the value before each iteration and finishes after its iterations', () => {
    const v = new Animated.Value(0);
    const seen: number[] = [];
    v.addListener(({ value: x }) => seen.push(x));
    let result: { finished: boolean } | undefined;
    Animated.loop(Animated.timing(v, { toValue: 1, duration: 20, easing: Easing.linear, useNativeDriver: false }), {
      iterations: 2,
    }).start((r) => {
      result = r;
    });
    expect(driver.runUntilIdle({ maxFrames: 100 }).idle).toBe(true);
    expect(result).toEqual({ finished: true });
    // resetAnimation restores the starting value without notifying listeners, so iteration 2
    // starts again from 0 and its first frame is 0.5.
    expect(seen).toEqual([0.5, 1, 0.5, 1]);
  });

  test('interpolate: segments, extrapolation, colours and strings', () => {
    const v = new Animated.Value(0);
    const multi = v.interpolate({ inputRange: [0, 10, 20], outputRange: [0, 100, 0] });
    const clamped = v.interpolate({ inputRange: [0, 10], outputRange: [0, 1], extrapolate: 'clamp' });
    const identity = v.interpolate({ inputRange: [0, 10], outputRange: [0, 1], extrapolateRight: 'identity' });
    const extended = v.interpolate({ inputRange: [0, 10], outputRange: [0, 1] });
    const color = v.interpolate({ inputRange: [0, 10], outputRange: ['rgba(255, 0, 0, 1)', 'rgba(0, 0, 255, 0.5)'] });
    const angle = v.interpolate({ inputRange: [0, 10], outputRange: ['0deg', '90deg'] });

    v.setValue(5);
    expect(multi.__getValue()).toBe(50);
    expect(color.__getValue()).toBe('rgba(128, 0, 128, 0.75)');
    expect(angle.__getValue()).toBe('45deg');
    v.setValue(15);
    expect(multi.__getValue()).toBe(50);
    expect(clamped.__getValue()).toBe(1);
    expect(identity.__getValue()).toBe(15);
    expect(extended.__getValue()).toBe(1.5);
    v.setValue(-5);
    expect(clamped.__getValue()).toBe(0);
    expect(extended.__getValue()).toBe(-0.5);
  });

  test('add, multiply, modulo and diffClamp compose values', () => {
    const a = new Animated.Value(3);
    const b = new Animated.Value(4);
    const sum = Animated.add(a, b);
    const product = Animated.multiply(a, 2);
    const mod = Animated.modulo(b, 3);
    const clamp = Animated.diffClamp(a, 0, 5);
    expect([sum.__getValue(), product.__getValue(), mod.__getValue()]).toEqual([7, 6, 1]);
    // diffClamp accumulates deltas within [min, max]: 3 -> 10 (+7, capped at 5) -> 8 (-2) = 3.
    expect(clamp.__getValue()).toBe(3);
    a.setValue(10);
    expect(clamp.__getValue()).toBe(5);
    a.setValue(8);
    expect(clamp.__getValue()).toBe(3);
  });

  test('ValueXY keeps x and y, notifies listeners and maps to layout and transforms', () => {
    const xy = new Animated.ValueXY({ x: 1, y: 2 });
    const seen: Array<{ x: number; y: number }> = [];
    xy.addListener((v) => seen.push(v as unknown as { x: number; y: number }));
    xy.setValue({ x: 5, y: 6 });
    expect(xy.__getValue()).toEqual({ x: 5, y: 6 });
    expect(seen.at(-1)).toEqual({ x: 5, y: 6 });
    const layout = xy.getLayout();
    expect([value(layout.left), value(layout.top)]).toEqual([5, 6]);
    const { translateX, translateY } = Object.assign({}, ...xy.getTranslateTransform()) as {
      translateX: InstanceType<typeof Animated.Value>;
      translateY: InstanceType<typeof Animated.Value>;
    };
    expect([value(translateX), value(translateY)]).toEqual([5, 6]);
  });

  test('event maps the native event into values and calls the listener; forkEvent adds one', () => {
    const y = new Animated.Value(0);
    const listened: number[] = [];
    const handler = Animated.event([{ nativeEvent: { contentOffset: { y } } }], {
      useNativeDriver: false,
      listener: (e: { nativeEvent: { contentOffset: { y: number } } }) => listened.push(e.nativeEvent.contentOffset.y),
    }) as unknown as (e: unknown) => void;
    handler({ nativeEvent: { contentOffset: { y: 42 } } });
    expect(value(y)).toBe(42);
    expect(listened).toEqual([42]);

    const forked: number[] = [];
    const both = Animated.forkEvent(handler, (e: { nativeEvent: { contentOffset: { y: number } } }) =>
      forked.push(e.nativeEvent.contentOffset.y)
    ) as unknown as (e: unknown) => void;
    both({ nativeEvent: { contentOffset: { y: 7 } } });
    expect([value(y), listened.at(-1), forked]).toEqual([7, 7, [7]]);
  });

  test('a timing whose toValue is a node tracks it', () => {
    const leader = new Animated.Value(1);
    const follower = new Animated.Value(0);
    Animated.timing(follower, { toValue: leader, duration: 0, useNativeDriver: false }).start();
    expect(value(follower)).toBe(1);
    leader.setValue(5);
    expect(value(follower)).toBe(5);
  });

  test('createAnimatedComponent re-renders the host view on each frame through the reconciler', () => {
    const opacity = new Animated.Value(0);
    const root = createOpenPeachRoot();
    root.render(React.createElement(AnimatedHostView, { testID: 'fade', style: { opacity } }));
    const fade = () => {
      const find = (n: SceneNode | null): SceneNode | null =>
        !n ? null : n.testID === 'fade' ? n : (n.children ?? []).map(find).find(Boolean) ?? null;
      return find(root.getSceneTree());
    };
    expect(fade()?.style?.opacity).toBe(0);
    Animated.timing(opacity, { toValue: 1, duration: 100, easing: Easing.linear, useNativeDriver: false }).start();
    for (let frame = 1; frame <= 5; frame++) driver.advanceFrame();
    expect(fade()?.style?.opacity).toBeCloseTo(0.5, 10);
    driver.runUntilIdle({ maxFrames: 100 });
    expect(fade()?.style?.opacity ?? 1).toBe(1);
    root.unmount();
  });

  test('Animated.View, Text, Image and ScrollView render their current values as React elements', () => {
    // The host builders double as React components (the reconciler renders them as function components).
    type Props = Record<string, unknown>;
    const host = (c: unknown) => c as React.ComponentType<React.PropsWithChildren<Props>>;
    const progress = new Animated.Value(0);
    const translateY = progress.interpolate({ inputRange: [0, 1], outputRange: [40, 0] });
    const root = createOpenPeachRoot();
    root.render(
      React.createElement(
        host(Animated.ScrollView),
        { testID: 'scroll', style: { opacity: progress } },
        React.createElement(host(Animated.View), { testID: 'view', style: { transform: [{ translateY }] } }),
        React.createElement(host(Animated.Text), { testID: 'text', style: { opacity: progress } }, 'Hello'),
        React.createElement(host(Animated.Image), {
          testID: 'image',
          source: { uri: 'https://example.com/a.png' },
          style: { width: 10, height: 10, opacity: progress },
        })
      )
    );
    const node = (id: string) => {
      const find = (n: SceneNode | null): SceneNode | null =>
        !n ? null : n.testID === id ? n : (n.children ?? []).map(find).find(Boolean) ?? null;
      return find(root.getSceneTree());
    };
    const translate = () => {
      const style = node('view')?.style;
      if (typeof style?.translateY === 'number') return style.translateY;
      return (style?.transform as Array<{ translateY?: number }> | undefined)?.[0]?.translateY ?? 0;
    };
    expect(translate()).toBe(40);
    expect(node('text')?.style?.opacity).toBe(0);
    Animated.timing(progress, { toValue: 1, duration: 40, easing: Easing.linear, useNativeDriver: false }).start();
    driver.advanceFrame();
    driver.advanceFrame();
    for (const id of ['scroll', 'text', 'image']) expect(node(id)?.style?.opacity).toBeCloseTo(0.5, 10);
    expect(translate()).toBeCloseTo(20, 10);
    driver.runUntilIdle({ maxFrames: 10 });
    for (const id of ['scroll', 'text', 'image']) expect(node(id)?.style?.opacity ?? 1).toBe(1);
    expect(translate()).toBe(0);
    root.unmount();
  });

  test('re-rendering an animated component with new props does not stop its running animation', () => {
    const x = new Animated.Value(0);
    let rerender: (() => void) | null = null;
    function Card() {
      const [, setTick] = React.useState(0);
      rerender = () => setTick((t) => t + 1);
      return React.createElement(AnimatedHostView, { testID: 'card', style: { opacity: x } });
    }
    const root = createOpenPeachRoot();
    root.render(React.createElement(Card));
    let result: { finished: boolean } | undefined;
    Animated.timing(x, { toValue: 1, duration: 40, easing: Easing.linear, useNativeDriver: false }).start((r) => {
      result = r;
    });
    driver.advanceFrame();
    root.flushSync(() => rerender!());
    expect(result).toBeUndefined();
    driver.advanceFrame();
    expect(value(x)).toBeCloseTo(0.5, 10);
    driver.runUntilIdle({ maxFrames: 10 });
    expect(result).toEqual({ finished: true });
    root.unmount();
  });

  test('an interaction animation holds InteractionManager tasks until it ends', async () => {
    const v = new Animated.Value(0);
    Animated.timing(v, { toValue: 1, duration: 30, easing: Easing.linear, useNativeDriver: false }).start();
    let ran = false;
    const done = InteractionManager.runAfterInteractions(() => {
      ran = true;
    });
    // InteractionManager processes its queue on setImmediate; the open handle keeps the task queued.
    await new Promise((resolve) => setImmediate(resolve));
    expect(ran).toBe(false);
    expect(driver.runUntilIdle({ maxFrames: 10 }).idle).toBe(true);
    await Promise.race([
      done,
      new Promise((_, reject) => setTimeout(() => reject(new Error('task did not run after the animation')), 1000)),
    ]);
    expect(ran).toBe(true);
  });
});
