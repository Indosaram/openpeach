import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import {
  Animated,
  Easing,
  createManualFrameDriver,
  setAnimationFrameDriver,
  type AnimationFrameDriver,
  type ManualFrameDriver,
} from '../src/index.ts';

const FRAME_MS = 10;

let driver: ManualFrameDriver;
let previousDriver: AnimationFrameDriver;

beforeEach(() => {
  driver = createManualFrameDriver({ startTimeMs: 1000, frameMs: FRAME_MS });
  previousDriver = setAnimationFrameDriver(driver);
});

afterEach(() => {
  expect(driver.runUntilIdle({ maxFrames: 5000 }).idle).toBe(true);
  setAnimationFrameDriver(previousDriver);
});

const value = (node: { __getValue(): unknown }) => node.__getValue() as number;

const linear = (node: InstanceType<typeof Animated.Value>, toValue: number) =>
  Animated.timing(node, { toValue, duration: 20, easing: Easing.linear, useNativeDriver: false });

describe('Animated.sequence restart (AnimatedImplementation.js sequenceImpl, RN >=0.75)', () => {
  test('a finished sequence started again without reset() runs from its first animation', () => {
    const a = new Animated.Value(0);
    const b = new Animated.Value(0);
    const seq = Animated.sequence([linear(a, 1), linear(b, 1)]);
    const results: { finished: boolean }[] = [];
    seq.start((r) => results.push(r));
    expect(driver.runUntilIdle({ maxFrames: 100 }).idle).toBe(true);
    expect(results).toEqual([{ finished: true }]);

    a.setValue(0);
    b.setValue(0);
    expect(() => seq.start((r) => results.push(r))).not.toThrow();
    driver.advanceFrame();
    expect([value(a), value(b)]).toEqual([0.5, 0]);
    expect(driver.runUntilIdle({ maxFrames: 100 }).idle).toBe(true);
    expect([value(a), value(b)]).toEqual([1, 1]);
    expect(results).toEqual([{ finished: true }, { finished: true }]);
  });

  test('loop(sequence, { resetBeforeIteration: false }) runs every iteration', () => {
    const a = new Animated.Value(0);
    let starts = 0;
    const counted = linear(a, 1);
    const original = counted.start;
    counted.start = (cb) => {
      starts++;
      original(cb);
    };
    let result: { finished: boolean } | undefined;
    Animated.loop(Animated.sequence([counted]), { iterations: 3, resetBeforeIteration: false }).start((r) => {
      result = r;
    });
    expect(driver.runUntilIdle({ maxFrames: 100 }).idle).toBe(true);
    expect(starts).toBe(3);
    expect(result).toEqual({ finished: true });
  });
});
