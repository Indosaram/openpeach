import { describe, expect, test } from 'bun:test';
import {
  DEFAULT_SPRING,
  FrameLoop,
  fallbackStepSpring,
  findByTestId,
  isNativeLoaded,
  nativeStepSpring,
  type SceneNodeInput,
  type SpringState,
} from '../src/index.ts';

function createRowList(rows: number): () => SceneNodeInput {
  return () => ({
    type: 'ScrollView',
    testID: 'list',
    children: Array.from({ length: rows }, (_, i) => ({
      type: 'View',
      style: { flexDirection: 'row', padding: 8 },
      children: [
        { type: 'Text', text: `Row ${i}` },
        { type: 'Button', text: 'Go', onPress() {} },
      ],
    })),
  });
}

/** Seconds of simulated time until a 0 -> 100 spring settles when stepped at `hz`. */
function settleSeconds(
  step: (s: SpringState, target: number, dtSec: number) => Required<SpringState>,
  hz: number
): number {
  let state: SpringState = { value: 0, velocity: 0, settled: false };
  let frames = 0;
  while (!state.settled && frames < 10_000) {
    state = step(state, 100, 1 / hz);
    frames += 1;
  }
  return frames / hz;
}

describe('FrameLoop presentation animation tracks', () => {
  test('non-animated nodes create no spring or timing tracks', () => {
    const loop = new FrameLoop({ renderRoot: createRowList(200) });
    for (let i = 0; i < 5; i++) loop.step();

    expect(loop.springs.size).toBe(0);
    expect(loop.timings.size).toBe(0);
  });

  test('tracks are pruned when animated nodes unmount (rotating testIDs)', () => {
    let n = 10;
    let generation = 0;
    const loop = new FrameLoop({
      renderRoot: () => ({
        type: 'View',
        children: Array.from({ length: n }, (_, i) => ({
          type: 'View',
          testID: `item-${i + generation * 7}`,
          spring: true,
        })),
      }),
    });

    for (let k = 0; k < 60; k++) {
      generation = k;
      n = 10 + (k % 3);
      loop.step();
    }

    // 9 animatable props per live animated node; nothing left over from earlier generations.
    expect(loop.springs.size).toBe(n * 9);
    expect([...loop.springs.keys()].every((key) => key.startsWith('item-'))).toBe(true);
    const liveIds = new Set(Array.from({ length: n }, (_, i) => `item-${i + generation * 7}`));
    expect([...loop.springs.keys()].every((key) => liveIds.has(key.split(':')[0]!))).toBe(true);
  });

  test('timing tracks are dropped when a node stops animating', () => {
    let animated = true;
    let x = 0;
    const loop = new FrameLoop({
      renderRoot: () => ({
        type: 'View',
        testID: 'box',
        timing: animated ? { durationMs: 100 } : undefined,
        style: { width: 10, height: 10, translateX: x },
      }),
    });
    x = 50;
    loop.step();
    expect(loop.timings.size).toBe(9);

    animated = false;
    loop.step();
    expect(loop.timings.size).toBe(0);
    expect(loop.springs.size).toBe(0);
  });

  test('adding spring together with a new target animates from the previous frame value', () => {
    let spring = false;
    let x = 0;
    const loop = new FrameLoop({
      renderRoot: () => ({
        type: 'View',
        testID: 'box',
        spring: spring || undefined,
        style: { width: 10, height: 10, translateX: x },
      }),
    });

    spring = true;
    x = 100;
    const tx = findByTestId(loop.step().scene, 'box')!.presentationTransform.translateX;
    expect(tx).toBeGreaterThan(0);
    expect(tx).toBeLessThan(100);
  });

  test('step(0) registers a new target without advancing springs or timings', () => {
    let x = 0;
    const loop = new FrameLoop({
      renderRoot: () => ({
        type: 'View',
        children: [
          { type: 'View', testID: 'spring-box', spring: true, style: { translateX: x } },
          { type: 'View', testID: 'timing-box', timing: { durationMs: 200 }, style: { translateX: x } },
        ],
      }),
    });

    x = 100;
    for (let i = 0; i < 2; i++) {
      const scene = loop.step(0).scene;
      expect(findByTestId(scene, 'spring-box')!.presentationTransform.translateX).toBe(0);
      expect(findByTestId(scene, 'timing-box')!.presentationTransform.translateX).toBe(0);
    }

    const moved = loop.step().scene;
    expect(findByTestId(moved, 'spring-box')!.presentationTransform.translateX).toBeGreaterThan(0);
    expect(findByTestId(moved, 'timing-box')!.presentationTransform.translateX).toBeGreaterThan(0);
  });

  test('drains only due inputs and keeps future ones queued in order', () => {
    const taps: string[] = [];
    const loop = new FrameLoop({
      renderRoot: () => ({
        type: 'View',
        style: { width: 393, height: 852 },
        children: [
          { type: 'Button', testID: 'a', onPress: () => taps.push('a'), style: { width: 100, height: 50 } },
        ],
      }),
    });

    loop.enqueueInput({ type: 'tap', x: 10, y: 10, timestampMs: 100 });
    loop.enqueueInput({ type: 'tap', x: 10, y: 10, timestampMs: 0 });
    loop.enqueueInput({ type: 'tap', x: 10, y: 10, timestampMs: 40 });
    loop.step(16);
    expect(taps.length).toBe(1);
    expect(loop.inputQueue.map((e) => e.timestampMs)).toEqual([100, 40]);
    loop.step(30);
    expect(taps.length).toBe(2);
    expect(loop.inputQueue.map((e) => e.timestampMs)).toEqual([100]);
  });
});

describe('FrameLoop sceneHash', () => {
  const createApp = () => {
    const state = {
      text: 'hello',
      x: 0,
      width: 120,
      glass: undefined as Record<string, unknown> | undefined,
      vector: undefined as unknown,
    };
    const render = (): SceneNodeInput => ({
      type: 'View',
      testID: 'root',
      style: { width: 393, height: 852 },
      children: [
        {
          type: 'Text',
          testID: 'label',
          text: state.text,
          style: { width: state.width, height: 20, translateX: state.x },
          glassEffect: state.glass,
          vectorDrawList: state.vector,
        } as SceneNodeInput,
      ],
    });
    return { state, render };
  };

  test('is deterministic across runs and sensitive to text, rect, transform, glass and vectors', () => {
    const a = createApp();
    const b = createApp();
    const loopA = new FrameLoop({ renderRoot: a.render });
    const loopB = new FrameLoop({ renderRoot: b.render });
    expect(loopA.step().sceneHash).toBe(loopB.step().sceneHash);

    const seen = new Set<string>([loopA.computeSceneHash()]);
    const mutations: Array<() => void> = [
      () => (a.state.text = 'hellO'),
      () => (a.state.width = 121),
      () => (a.state.x = 0.5),
      () => (a.state.glass = { variant: 'regular' }),
      () =>
        (a.state.vector = {
          viewBox: { width: 10, height: 10 },
          commands: [{ type: 'path', d: 'M0 0L10 10', paint: { fill: '#000000' } }],
        }),
    ];
    for (const mutate of mutations) {
      mutate();
      const hash = loopA.step().sceneHash;
      expect(hash).toMatch(/^[0-9a-f]{8}$/);
      expect(seen.has(hash)).toBe(false);
      seen.add(hash);
    }
  });

  test('does not serialize the scene through JSON.stringify', () => {
    const loop = new FrameLoop({ renderRoot: createRowList(50) });
    const original = JSON.stringify;
    let calls = 0;
    JSON.stringify = ((...args: Parameters<typeof JSON.stringify>) => {
      calls += 1;
      return original(...args);
    }) as typeof JSON.stringify;
    try {
      loop.computeSceneHash();
    } finally {
      JSON.stringify = original;
    }
    expect(calls).toBe(0);
  });
});

describe('Spring integrator substepping', () => {
  test('native engine matches the TS fallback bit-for-bit across frame lengths', () => {
    expect(isNativeLoaded()).toBe(true);
    for (const dt of [0, 1 / 240, 1 / 120, 1 / 60, 0.016667, 1 / 30, 0.1, 1, Number.NaN]) {
      let nativeState: SpringState = { value: -20, velocity: 35, settled: false };
      let tsState: SpringState = { ...nativeState };
      for (let i = 0; i < 30; i++) {
        nativeState = nativeStepSpring(nativeState, 100, dt, DEFAULT_SPRING);
        tsState = fallbackStepSpring(tsState, 100, dt, DEFAULT_SPRING);
        expect(nativeState).toEqual(tsState);
      }
    }
  });

  test('zero, negative and NaN dt leave the spring untouched', () => {
    const start = { value: 3, velocity: -7, settled: false };
    for (const step of [nativeStepSpring, fallbackStepSpring]) {
      for (const dt of [0, -0.016, Number.NaN]) {
        const next = step(start, 100, dt);
        expect(next.value).toBe(3);
        expect(next.velocity).toBe(-7);
        expect(next.settled).toBe(false);
      }
    }
  });

  test('settling time is frame-rate independent at 30/60/120Hz and long frames do not dilate time', () => {
    for (const step of [nativeStepSpring, fallbackStepSpring]) {
      const at60 = settleSeconds(step, 60);
      expect(Math.abs(settleSeconds(step, 30) - at60) / at60).toBeLessThan(0.05);
      expect(Math.abs(settleSeconds(step, 120) - at60) / at60).toBeLessThan(0.05);
      // 10Hz settles within its 100ms frame quantization instead of ~3x later.
      expect(Math.abs(settleSeconds(step, 10) - at60) / at60).toBeLessThan(0.15);

      // One 100ms frame covers the same simulated time as six 60Hz frames.
      let sixFrames: SpringState = { value: 0, velocity: 0 };
      for (let i = 0; i < 6; i++) sixFrames = step(sixFrames, 100, 1 / 60);
      const oneFrame = step({ value: 0, velocity: 0 }, 100, 0.1);
      expect(oneFrame.value).toBeCloseTo(sixFrames.value, 6);
      expect(oneFrame.velocity).toBeCloseTo(sixFrames.velocity, 6);
    }
  });
});

describe('FrameLoop long press fallback to onPress', () => {
  const holdButton = (handlers: { onPress?: () => void; onLongPress?: () => void }) => {
    const loop = new FrameLoop({
      renderRoot: () => ({
        type: 'View',
        style: { width: 393, height: 852 },
        children: [
          { type: 'Button', testID: 'btn', style: { width: 100, height: 50 }, ...handlers },
        ],
      }),
    });
    const t0 = loop.displayTimestampMs;
    loop.enqueueInput({ type: 'pointerDown', x: 20, y: 20, timestampMs: t0 });
    loop.step(16);
    for (let elapsed = 16; elapsed < 750; elapsed += 50) loop.step(50);
    loop.enqueueInput({ type: 'pointerUp', x: 20, y: 20, timestampMs: loop.displayTimestampMs });
    loop.step(16);
  };

  test('onPress-only target still fires onPress after a 750ms hold', () => {
    let presses = 0;
    holdButton({ onPress: () => (presses += 1) });
    expect(presses).toBe(1);
  });

  test('target with onLongPress receives the long press instead of onPress', () => {
    let presses = 0;
    let longPresses = 0;
    holdButton({ onPress: () => (presses += 1), onLongPress: () => (longPresses += 1) });
    expect(longPresses).toBe(1);
    expect(presses).toBe(0);
  });
});
