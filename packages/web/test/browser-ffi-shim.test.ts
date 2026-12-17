import { describe, expect, test } from 'bun:test';
import {
  DEFAULT_SPRING as HOST_DEFAULT_SPRING,
  fallbackStepSpring,
  type SpringState,
} from '../../core/src/ffi.ts';
import { DEFAULT_SPRING, nativeStepSpring } from '../src/browser-ffi-shim.ts';

describe('browser-ffi-shim spring integrator', () => {
  test('matches the host TS/native integrator bit-for-bit, including partial configs', () => {
    expect(DEFAULT_SPRING).toEqual(HOST_DEFAULT_SPRING);
    const configs = [undefined, { stiffness: 180, damping: 20 }, { mass: 0, precision: -1 }];
    for (const config of configs) {
      for (const dt of [0, 1 / 120, 1 / 60, 0.016667, 1 / 30, 0.1, 1, Number.NaN]) {
        let shimState: SpringState = { value: -20, velocity: 35, settled: false };
        let hostState: SpringState = { ...shimState };
        for (let i = 0; i < 30; i++) {
          shimState = nativeStepSpring(shimState, 100, dt, config);
          hostState = fallbackStepSpring(hostState, 100, dt, config);
          expect(shimState).toEqual(hostState);
          expect(Number.isFinite(shimState.value)).toBe(true);
        }
      }
    }
  });
});
