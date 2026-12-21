import { describe, expect, test } from 'bun:test';
import {
  loop,
  parallel,
  type CompositeAnimation,
  type EndCallback,
} from '../src/runtime/animated-driver.ts';

function createManualAnimation(): {
  anim: CompositeAnimation;
  starts: number;
  stops: number;
  finish: (finished?: boolean) => void;
} {
  let activeCb: EndCallback | undefined;
  const ctrl = {
    starts: 0,
    stops: 0,
    finish(finished = true) {
      const cb = activeCb;
      activeCb = undefined;
      cb?.({ finished });
    },
    anim: {
      start(cb?: EndCallback) {
        ctrl.starts++;
        activeCb = cb;
      },
      stop() {
        ctrl.stops++;
        const cb = activeCb;
        activeCb = undefined;
        cb?.({ finished: false });
      },
      reset() {
        activeCb = undefined;
      },
      _startNativeLoop() {},
      _isUsingNativeDriver: () => false,
    } satisfies CompositeAnimation,
  };
  return ctrl;
}

describe('Animated.parallel and Animated.loop restart/stop state-machine invariants', () => {
  test('Animated.parallel stop() still stops child animations on a second start() after completion', () => {
    const a = createManualAnimation();
    const b = createManualAnimation();
    const comp = parallel([a.anim, b.anim]);

    const results: boolean[] = [];

    // Run 1: completes normally
    comp.start((r) => results.push(r.finished));
    expect(a.starts).toBe(1);
    expect(b.starts).toBe(1);
    a.finish(true);
    b.finish(true);
    expect(results).toEqual([true]);

    // Run 2: start again without calling reset(), then stop() mid-flight
    comp.start((r) => results.push(r.finished));
    expect(a.starts).toBe(2);
    expect(b.starts).toBe(2);

    comp.stop();
    expect(a.stops).toBe(1);
    expect(b.stops).toBe(1);
    expect(results).toEqual([true, false]);
  });

  test('Animated.loop can be restarted after stop() or finite iteration completion', () => {
    const child = createManualAnimation();
    const looping = loop(child.anim, { iterations: 2 });

    const results: boolean[] = [];

    // Run 1: stop mid-flight during iteration 1
    looping.start((r) => results.push(r.finished));
    expect(child.starts).toBe(1);
    looping.stop();
    expect(child.stops).toBe(1);
    expect(results).toEqual([false]);

    // Run 2: restart after stop() must execute all 2 iterations again
    looping.start((r) => results.push(r.finished));
    expect(child.starts).toBe(2);
    child.finish(true);
    expect(child.starts).toBe(3);
    child.finish(true);
    expect(results).toEqual([false, true]);

    // Run 3: restart after finite completion must execute all 2 iterations again
    looping.start((r) => results.push(r.finished));
    expect(child.starts).toBe(4);
    child.finish(true);
    expect(child.starts).toBe(5);
    child.finish(true);
    expect(results).toEqual([false, true, true]);
  });
});
