/**
 * @openpeach/react-native — `react-native-reanimated` Frame-Clock Engine (`reanimated.ts`)
 *
 * Deterministic 60fps+ frame-clock animation engine subscribed to `@openpeach/core` `FrameLoop`
 * ticks (zero `setTimeout` instant jumps). Implements:
 *   - Persistent `useSharedValue`, `makeMutable`, `useDerivedValue`, `useAnimatedStyle`
 *   - `withTiming` (full `Easing` curve library), `withSpring` (sub-stepped RK4 physics solver),
 *     `withSequence`, `withDelay`, `withRepeat`, `cancelAnimation`
 *   - `interpolate`, `interpolateColor`, `Extrapolation` / `Extrapolate`
 *   - `runOnJS`, `runOnUI`
 *   - `Animated.View`, `Animated.Text`, `Animated.Image`, `Animated.ScrollView`,
 *     `createAnimatedComponent`
 */

import React, { useEffect, useRef } from 'react';
import type { FrameLoop, FrameTickCallback } from '../../../core/src/frameloop.ts';
import type { CommitAnimation } from '../../../core/src/scene-commit-format.ts';
import {
  compileDeclarativeSpecToCommitOp,
  resolveLayerTarget,
  type DeclarativeBindingMapping,
  type ReanimatedLayerProperty,
} from '../reanimated-compositor-graph.ts';

// ============================================================================
// Brand Symbols & Public Types
// ============================================================================

export const REANIMATED_SHARED_VALUE_BRAND = '__openpeach_reanimated_sv__';
export const REANIMATED_ANIMATION_BRAND = '__openpeach_reanimated_anim__';
export const REANIMATED_STYLE_BRAND = '__openpeach_reanimated_style__';

export type EasingFn = (t: number) => number;
export type AnimationCallback = (finished: boolean, current?: number | string) => void;

export interface SharedValue<T = number> {
  readonly [REANIMATED_SHARED_VALUE_BRAND]: true;
  value: T;
  get(): T;
  set(next: T | AnimationDescriptor<T>): void;
  addListener(listener: (value: T) => void): () => void;
  removeListener(listener: (value: T) => void): void;
  modify(modifier: (value: T) => T): void;
}

export type DerivedValue<T = number> = Readonly<SharedValue<T>>;

export interface WithTimingConfig {
  duration?: number;
  easing?: EasingFn;
}

export interface WithSpringConfig {
  mass?: number;
  stiffness?: number;
  damping?: number;
  velocity?: number;
  restDisplacementThreshold?: number;
  restSpeedThreshold?: number;
  overshootClamping?: boolean;
  dampingRatio?: number;
  duration?: number;
}

export interface WithDecayConfig {
  velocity?: number;
  deceleration?: number;
  clamp?: readonly [number, number];
  velocityFactor?: number;
  rubberBandEffect?: boolean;
  rubberBandFactor?: number;
}

export type DeclarativeAnimationSpec =
  | {
      kind: 'timing';
      toValue: number | string;
      durationMs: number;
      bezier: [number, number, number, number] | null;
      easing: EasingFn;
    }
  | {
      kind: 'spring';
      toValue: number;
      mass: number;
      stiffness: number;
      damping: number;
      velocity: number;
      restDisplacementThreshold: number;
      restSpeedThreshold: number;
      overshootClamping: boolean;
    }
  | {
      kind: 'decay';
      velocity: number;
      deceleration: number;
      clamp?: readonly [number, number];
    };

export interface AnimationInstance<T = number> {
  readonly kind: string;
  start(currentValue: T, nowMs: number): void;
  step(dtMs: number, nowMs: number): { value: T; finished: boolean; leftoverMs: number };
  cancel(): void;
}

export interface AnimationDescriptor<T = number> {
  readonly [REANIMATED_ANIMATION_BRAND]: true;
  readonly kind: 'timing' | 'spring' | 'decay' | 'sequence' | 'delay' | 'repeat';
  readonly spec?: DeclarativeAnimationSpec;
  createInstance(): AnimationInstance<T>;
}

export interface ReanimatedStyleHandle {
  readonly [REANIMATED_STYLE_BRAND]: true;
  evaluate(): Record<string, unknown>;
  subscribe(listener: () => void): () => void;
  dispose(): void;
  [key: string]: unknown;
}

export const Extrapolation = {
  EXTEND: 'extend',
  CLAMP: 'clamp',
  IDENTITY: 'identity',
} as const;

export const Extrapolate = Extrapolation;

export const ReduceMotion = {
  System: 'system',
  Always: 'always',
  Never: 'never',
} as const;

export type ReduceMotionType = (typeof ReduceMotion)[keyof typeof ReduceMotion];

export type ExtrapolationType = (typeof Extrapolation)[keyof typeof Extrapolation];

export type ExtrapolationConfig =
  | ExtrapolationType
  | {
      extrapolateLeft?: ExtrapolationType;
      extrapolateRight?: ExtrapolationType;
    };

// ============================================================================
// Easing Curves
// ============================================================================

function clamp01(t: number): number {
  if (!Number.isFinite(t)) return 0;
  return t < 0 ? 0 : t > 1 ? 1 : t;
}

function cubicBezier(x1: number, y1: number, x2: number, y2: number): EasingFn {
  const cx = 3 * x1;
  const bx = 3 * (x2 - x1) - cx;
  const ax = 1 - cx - bx;

  const cy = 3 * y1;
  const by = 3 * (y2 - y1) - cy;
  const ay = 1 - cy - by;

  const sampleX = (u: number) => ((ax * u + bx) * u + cx) * u;
  const sampleY = (u: number) => ((ay * u + by) * u + cy) * u;
  const sampleDerivX = (u: number) => (3 * ax * u + 2 * bx) * u + cx;

  const fn: EasingFn & { __bezier?: [number, number, number, number] } = (t: number) => {
    const x = clamp01(t);
    if (x === 0 || x === 1) return x;
    // Newton-Raphson with bisection fallback
    let u = x;
    for (let i = 0; i < 6; i++) {
      const err = sampleX(u) - x;
      if (Math.abs(err) < 1e-6) return sampleY(u);
      const d = sampleDerivX(u);
      if (Math.abs(d) < 1e-6) break;
      u = clamp01(u - err / d);
    }
    let lo = 0;
    let hi = 1;
    u = x;
    for (let i = 0; i < 12; i++) {
      const val = sampleX(u);
      if (Math.abs(val - x) < 1e-6) break;
      if (val < x) lo = u;
      else hi = u;
      u = (lo + hi) * 0.5;
    }
    return sampleY(u);
  };
  fn.__bezier = [x1, y1, x2, y2];
  return fn;
}

export const Easing = {
  linear: (t: number): number => clamp01(t),
  quad: (t: number): number => {
    const x = clamp01(t);
    return x * x;
  },
  cubic: (t: number): number => {
    const x = clamp01(t);
    return x * x * x;
  },
  poly:
    (n: number): EasingFn =>
    (t: number) =>
      Math.pow(clamp01(t), n),
  sin: (t: number): number => 1 - Math.cos((clamp01(t) * Math.PI) / 2),
  circle: (t: number): number => {
    const x = clamp01(t);
    return 1 - Math.sqrt(Math.max(0, 1 - x * x));
  },
  exp: (t: number): number => {
    const x = clamp01(t);
    return x === 0 ? 0 : Math.pow(2, 10 * (x - 1));
  },
  elastic:
    (bounciness = 1): EasingFn =>
    (t: number) => {
      const x = clamp01(t);
      if (x === 0 || x === 1) return x;
      const p = bounciness * Math.PI;
      return 1 - Math.pow(Math.cos((x * Math.PI) / 2), 3) * Math.cos(x * p);
    },
  back:
    (s = 1.70158): EasingFn =>
    (t: number) => {
      const x = clamp01(t);
      return x * x * ((s + 1) * x - s);
    },
  bounce: (t: number): number => {
    const x = clamp01(t);
    if (x < 1 / 2.75) {
      return 7.5625 * x * x;
    } else if (x < 2 / 2.75) {
      const u = x - 1.5 / 2.75;
      return 7.5625 * u * u + 0.75;
    } else if (x < 2.5 / 2.75) {
      const u = x - 2.25 / 2.75;
      return 7.5625 * u * u + 0.9375;
    }
    const u = x - 2.625 / 2.75;
    return 7.5625 * u * u + 0.984375;
  },
  bezier: cubicBezier,
  ease: cubicBezier(0.42, 0, 1, 1),
  in:
    (easing: EasingFn): EasingFn =>
    (t: number) =>
      easing(clamp01(t)),
  out:
    (easing: EasingFn): EasingFn =>
    (t: number) =>
      1 - easing(1 - clamp01(t)),
  inOut:
    (easing: EasingFn): EasingFn =>
    (t: number) => {
      const x = clamp01(t);
      if (x < 0.5) return easing(x * 2) / 2;
      return 1 - easing((1 - x) * 2) / 2;
    },
};

// ============================================================================
// Color Parsing & Interpolation
// ============================================================================

interface RgbaTuple {
  r: number;
  g: number;
  b: number;
  a: number;
}

const NAMED_COLORS: Record<string, RgbaTuple> = {
  transparent: { r: 0, g: 0, b: 0, a: 0 },
  black: { r: 0, g: 0, b: 0, a: 1 },
  white: { r: 255, g: 255, b: 255, a: 1 },
  red: { r: 255, g: 0, b: 0, a: 1 },
  green: { r: 0, g: 128, b: 0, a: 1 },
  blue: { r: 0, g: 0, b: 255, a: 1 },
  yellow: { r: 255, g: 255, b: 0, a: 1 },
  cyan: { r: 0, g: 255, b: 255, a: 1 },
  magenta: { r: 255, g: 0, b: 255, a: 1 },
  gray: { r: 128, g: 128, b: 128, a: 1 },
  grey: { r: 128, g: 128, b: 128, a: 1 },
  orange: { r: 255, g: 165, b: 0, a: 1 },
  purple: { r: 128, g: 0, b: 128, a: 1 },
};

function parseColor(input: string): RgbaTuple | null {
  if (typeof input !== 'string') return null;
  const s = input.trim().toLowerCase();
  if (NAMED_COLORS[s]) return { ...NAMED_COLORS[s]! };

  if (s.startsWith('#')) {
    const hex = s.slice(1);
    if (hex.length === 3) {
      return {
        r: parseInt(hex[0]! + hex[0]!, 16),
        g: parseInt(hex[1]! + hex[1]!, 16),
        b: parseInt(hex[2]! + hex[2]!, 16),
        a: 1,
      };
    }
    if (hex.length === 4) {
      return {
        r: parseInt(hex[0]! + hex[0]!, 16),
        g: parseInt(hex[1]! + hex[1]!, 16),
        b: parseInt(hex[2]! + hex[2]!, 16),
        a: parseInt(hex[3]! + hex[3]!, 16) / 255,
      };
    }
    if (hex.length === 6) {
      return {
        r: parseInt(hex.slice(0, 2), 16),
        g: parseInt(hex.slice(2, 4), 16),
        b: parseInt(hex.slice(4, 6), 16),
        a: 1,
      };
    }
    if (hex.length === 8) {
      return {
        r: parseInt(hex.slice(0, 2), 16),
        g: parseInt(hex.slice(2, 4), 16),
        b: parseInt(hex.slice(4, 6), 16),
        a: parseInt(hex.slice(6, 8), 16) / 255,
      };
    }
    return null;
  }

  const rgbaMatch = s.match(
    /^rgba?\(\s*([0-9.]+)\s*,\s*([0-9.]+)\s*,\s*([0-9.]+)(?:\s*,\s*([0-9.]+))?\s*\)$/
  );
  if (rgbaMatch) {
    return {
      r: Math.min(255, Math.max(0, Number(rgbaMatch[1]))),
      g: Math.min(255, Math.max(0, Number(rgbaMatch[2]))),
      b: Math.min(255, Math.max(0, Number(rgbaMatch[3]))),
      a: rgbaMatch[4] !== undefined ? Math.min(1, Math.max(0, Number(rgbaMatch[4]))) : 1,
    };
  }
  return null;
}

function formatRgba(c: RgbaTuple): string {
  const r = Math.round(Math.min(255, Math.max(0, c.r)));
  const g = Math.round(Math.min(255, Math.max(0, c.g)));
  const b = Math.round(Math.min(255, Math.max(0, c.b)));
  const a = Math.round(Math.min(1, Math.max(0, c.a)) * 1000) / 1000;
  return `rgba(${r}, ${g}, ${b}, ${a})`;
}

export function interpolate(
  value: number,
  inputRange: readonly number[],
  outputRange: readonly number[],
  extrapolate?: ExtrapolationConfig
): number {
  const n = Math.min(inputRange.length, outputRange.length);
  if (n === 0) return value;
  if (n === 1) return outputRange[0]!;

  const extLeft: ExtrapolationType =
    typeof extrapolate === 'string'
      ? extrapolate
      : (extrapolate?.extrapolateLeft ?? Extrapolation.EXTEND);
  const extRight: ExtrapolationType =
    typeof extrapolate === 'string'
      ? extrapolate
      : (extrapolate?.extrapolateRight ?? Extrapolation.EXTEND);

  if (value <= inputRange[0]!) {
    if (extLeft === Extrapolation.CLAMP) return outputRange[0]!;
    if (extLeft === Extrapolation.IDENTITY) return value;
    const span = inputRange[1]! - inputRange[0]!;
    if (span === 0) return outputRange[0]!;
    const ratio = (value - inputRange[0]!) / span;
    return outputRange[0]! + ratio * (outputRange[1]! - outputRange[0]!);
  }

  if (value >= inputRange[n - 1]!) {
    if (extRight === Extrapolation.CLAMP) return outputRange[n - 1]!;
    if (extRight === Extrapolation.IDENTITY) return value;
    const span = inputRange[n - 1]! - inputRange[n - 2]!;
    if (span === 0) return outputRange[n - 1]!;
    const ratio = (value - inputRange[n - 2]!) / span;
    return outputRange[n - 2]! + ratio * (outputRange[n - 1]! - outputRange[n - 2]!);
  }

  for (let i = 0; i < n - 1; i++) {
    const in0 = inputRange[i]!;
    const in1 = inputRange[i + 1]!;
    if (value >= in0 && value <= in1) {
      const span = in1 - in0;
      if (span === 0) return outputRange[i + 1]!;
      const ratio = (value - in0) / span;
      return outputRange[i]! + ratio * (outputRange[i + 1]! - outputRange[i]!);
    }
  }
  return outputRange[n - 1]!;
}

export function interpolateColor(
  value: number,
  inputRange: readonly number[],
  outputRange: readonly string[]
): string {
  const n = Math.min(inputRange.length, outputRange.length);
  if (n === 0) return 'rgba(0, 0, 0, 0)';
  if (n === 1) return outputRange[0]!;

  const parsed = outputRange.slice(0, n).map((c) => parseColor(c) ?? { r: 0, g: 0, b: 0, a: 1 });
  const r = interpolate(
    value,
    inputRange,
    parsed.map((c) => c.r),
    Extrapolation.CLAMP
  );
  const g = interpolate(
    value,
    inputRange,
    parsed.map((c) => c.g),
    Extrapolation.CLAMP
  );
  const b = interpolate(
    value,
    inputRange,
    parsed.map((c) => c.b),
    Extrapolation.CLAMP
  );
  const a = interpolate(
    value,
    inputRange,
    parsed.map((c) => c.a),
    Extrapolation.CLAMP
  );
  return formatRgba({ r, g, b, a });
}

// ============================================================================
// Global Deterministic Frame-Clock Registry
// ============================================================================

interface ActiveSharedValueDriver {
  tick(dtMs: number, nowMs: number): void;
  hasActiveAnimation(): boolean;
}

const activeDrivers = new Set<ActiveSharedValueDriver>();
const attachedFrameLoops = new Map<FrameLoop, () => void>();
let clockNowMs = 0;

// Dependency tracking stack for `useDerivedValue` and `useAnimatedStyle`
const trackingStack: Array<Set<SharedValue<any>>> = [];

function trackRead(sv: SharedValue<any>): void {
  const current = trackingStack[trackingStack.length - 1];
  if (current) {
    current.add(sv);
  }
}

function runWithTracking<R>(fn: () => R): { result: R; deps: Set<SharedValue<any>> } {
  const deps = new Set<SharedValue<any>>();
  trackingStack.push(deps);
  try {
    const result = fn();
    return { result, deps };
  } finally {
    trackingStack.pop();
  }
}

/**
 * Advances all active Reanimated animations by `dtMs` on the deterministic frame clock.
 * Automatically called when a `FrameLoop` is attached via `attachReanimatedFrameLoop(loop)`.
 */
export function stepReanimatedClock(dtMs: number, nowMs?: number): void {
  const safeDt = typeof dtMs === 'number' && Number.isFinite(dtMs) && dtMs >= 0 ? dtMs : 0;
  clockNowMs = nowMs !== undefined && Number.isFinite(nowMs) ? nowMs : clockNowMs + safeDt;
  if (activeDrivers.size === 0) return;
  const snapshot = Array.from(activeDrivers);
  for (const driver of snapshot) {
    if (activeDrivers.has(driver)) {
      driver.tick(safeDt, clockNowMs);
      if (!driver.hasActiveAnimation()) {
        activeDrivers.delete(driver);
      }
    }
  }
}

/**
 * Subscribes the Reanimated frame-clock engine to a `FrameLoop` instance so every
 * `loop.step(dtMs)` deterministically advances all active springs, timings, sequences,
 * delays, and repeats before layout & presentation synchronization.
 */
export function attachReanimatedFrameLoop(loop: FrameLoop): () => void {
  const existing = attachedFrameLoops.get(loop);
  if (existing) return existing;
  const cb: FrameTickCallback = (dtMs, nowMs) => {
    stepReanimatedClock(dtMs, nowMs);
  };
  const unsub = loop.subscribeFrameTick(cb);
  const detach = () => {
    unsub();
    attachedFrameLoops.delete(loop);
  };
  attachedFrameLoops.set(loop, detach);
  return detach;
}

export function detachReanimatedFrameLoop(loop: FrameLoop): void {
  const detach = attachedFrameLoops.get(loop);
  if (detach) detach();
}

export function getActiveReanimatedCount(): number {
  return activeDrivers.size;
}

export function resetReanimatedEngine(): void {
  activeDrivers.clear();
  for (const detach of Array.from(attachedFrameLoops.values())) {
    detach();
  }
  attachedFrameLoops.clear();
  clockNowMs = 0;
}

// ============================================================================
// Animation Descriptor Helpers
// ============================================================================

export function isAnimationDescriptor(value: unknown): value is AnimationDescriptor<any> {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as Record<string, unknown>)[REANIMATED_ANIMATION_BRAND] === true
  );
}

export function isSharedValue(value: unknown): value is SharedValue<any> {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as Record<string, unknown>)[REANIMATED_SHARED_VALUE_BRAND] === true
  );
}

export function isReanimatedStyleHandle(value: unknown): value is ReanimatedStyleHandle {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as Record<string, unknown>)[REANIMATED_STYLE_BRAND] === true
  );
}

// ============================================================================
// Animation Drivers: withTiming, withSpring, withSequence, withDelay, withRepeat
// ============================================================================

export function withTiming<T extends number | string>(
  toValue: T,
  userConfig?: WithTimingConfig,
  callback?: AnimationCallback
): T {
  const rawDuration = userConfig?.duration;
  const duration =
    rawDuration === undefined || !Number.isFinite(rawDuration) ? 300 : Math.max(0, rawDuration);
  const easing = userConfig?.easing ?? Easing.inOut(Easing.quad);
  const isInvalidNumberTarget = typeof toValue === 'number' && !Number.isFinite(toValue);

  const createTimingInstance = (target: T, cb?: AnimationCallback): AnimationInstance<T> => {
    const invalidTarget = typeof target === 'number' && !Number.isFinite(target);
    let startVal: T = target;
    let startColor: RgbaTuple | null = null;
    let endColor: RgbaTuple | null = null;
    let currentVal: T = target;
    let elapsedMs = 0;
    let done = false;

    return {
      kind: 'timing',
      start(currentValue: T) {
        startVal = currentValue;
        currentVal = currentValue;
        elapsedMs = 0;
        done = false;
        if (typeof currentValue === 'string' && typeof target === 'string') {
          startColor = parseColor(currentValue);
          endColor = parseColor(target);
        }
      },
      step(dtMs: number) {
        if (invalidTarget) {
          done = true;
          cb?.(true, currentVal);
          return { value: currentVal, finished: true, leftoverMs: dtMs };
        }
        if (done) {
          return { value: target, finished: true, leftoverMs: dtMs };
        }
        if (duration <= 0) {
          currentVal = target;
          done = true;
          cb?.(true, target);
          return { value: target, finished: true, leftoverMs: dtMs };
        }
        elapsedMs += dtMs;
        const rawProgress = elapsedMs / duration;
        if (rawProgress >= 1) {
          const leftoverMs = Math.max(0, elapsedMs - duration);
          currentVal = target;
          done = true;
          cb?.(true, target);
          return { value: target, finished: true, leftoverMs };
        }
        const eased = easing(rawProgress);
        if (typeof startVal === 'number' && typeof target === 'number') {
          currentVal = (startVal + (target - startVal) * eased) as T;
        } else if (startColor && endColor) {
          currentVal = formatRgba({
            r: startColor.r + (endColor.r - startColor.r) * eased,
            g: startColor.g + (endColor.g - startColor.g) * eased,
            b: startColor.b + (endColor.b - startColor.b) * eased,
            a: startColor.a + (endColor.a - startColor.a) * eased,
          }) as T;
        } else {
          currentVal = rawProgress >= 0.5 ? target : startVal;
        }
        return { value: currentVal, finished: false, leftoverMs: 0 };
      },
      cancel() {
        if (!done) {
          done = true;
          cb?.(false, currentVal);
        }
      },
    };
  };

  const easingBezier =
    (easing as EasingFn & { __bezier?: [number, number, number, number] }).__bezier ??
    (easing === Easing.linear ? ([0, 0, 1, 1] as [number, number, number, number]) : null);

  const descriptor: AnimationDescriptor<T> & {
    createReversedInstance?: (target: T) => AnimationInstance<T>;
  } = {
    [REANIMATED_ANIMATION_BRAND]: true,
    kind: 'timing',
    spec: {
      kind: 'timing',
      toValue: isInvalidNumberTarget ? Number.NaN : toValue,
      durationMs: duration,
      bezier: easingBezier,
      easing,
    },
    createInstance(): AnimationInstance<T> {
      return createTimingInstance(
        isInvalidNumberTarget ? (Number.NaN as unknown as T) : toValue,
        callback
      );
    },
    createReversedInstance(target: T): AnimationInstance<T> {
      return createTimingInstance(target);
    },
  };

  return descriptor as unknown as T;
}

export function withSpring(
  toValue: number,
  userConfig?: WithSpringConfig,
  callback?: AnimationCallback
): number {
  const rawMass = userConfig?.mass;
  const mass = rawMass !== undefined && Number.isFinite(rawMass) ? Math.max(1e-4, rawMass) : 1;
  const rawStiffness = userConfig?.stiffness;
  let stiffness =
    rawStiffness !== undefined && Number.isFinite(rawStiffness) ? Math.max(1e-3, rawStiffness) : 100;
  const rawDamping = userConfig?.damping;
  let damping =
    rawDamping !== undefined && Number.isFinite(rawDamping) ? Math.max(1e-3, rawDamping) : 10;

  // Support Reanimated v3 duration + dampingRatio config if stiffness/damping not explicitly provided
  if (
    userConfig?.duration !== undefined &&
    Number.isFinite(userConfig.duration) &&
    userConfig.stiffness === undefined &&
    userConfig.damping === undefined
  ) {
    const durSec = Math.max(0.05, userConfig.duration / 1000);
    const zeta = Math.max(0.1, userConfig.dampingRatio ?? 0.5);
    const omega = (2 * Math.PI) / durSec;
    stiffness = mass * omega * omega;
    damping = 2 * zeta * Math.sqrt(stiffness * mass);
  }

  const rawVel = userConfig?.velocity;
  const initialVelocity = rawVel !== undefined && Number.isFinite(rawVel) ? rawVel : 0;
  const restDisplacementThreshold = Math.max(1e-5, userConfig?.restDisplacementThreshold ?? 0.01);
  const restSpeedThreshold = Math.max(1e-5, userConfig?.restSpeedThreshold ?? 0.01);
  const overshootClamping = Boolean(userConfig?.overshootClamping);

  const createSpringInstance = (target: number, cb?: AnimationCallback): AnimationInstance<number> => {
    const invalidTarget = !Number.isFinite(target);
    let x = 0;
    let startX = 0;
    let v = initialVelocity;
    let done = false;

    const accel = (pos: number, vel: number): number =>
      (-stiffness * (pos - target) - damping * vel) / mass;

    const rk4Step = (dtSec: number): void => {
      const k1x = v;
      const k1v = accel(x, v);

      const k2x = v + 0.5 * dtSec * k1v;
      const k2v = accel(x + 0.5 * dtSec * k1x, v + 0.5 * dtSec * k1v);

      const k3x = v + 0.5 * dtSec * k2v;
      const k3v = accel(x + 0.5 * dtSec * k2x, v + 0.5 * dtSec * k2v);

      const k4x = v + dtSec * k3v;
      const k4v = accel(x + dtSec * k3x, v + dtSec * k3v);

      x += (dtSec / 6) * (k1x + 2 * k2x + 2 * k3x + k4x);
      v += (dtSec / 6) * (k1v + 2 * k2v + 2 * k3v + k4v);
    };

    return {
      kind: 'spring',
      start(currentValue: number) {
        x = Number.isFinite(currentValue) ? currentValue : 0;
        startX = x;
        v = initialVelocity;
        done = false;
      },
      step(dtMs: number) {
        if (invalidTarget) {
          done = true;
          cb?.(true, x);
          return { value: x, finished: true, leftoverMs: dtMs };
        }
        if (done) {
          return { value: target, finished: true, leftoverMs: dtMs };
        }
        if (dtMs <= 0) {
          return { value: x, finished: false, leftoverMs: 0 };
        }

        // Sub-step RK4 at <= 1/240s for rock-solid stability across all stiffness values
        const maxSubStepSec = 1 / 240;
        let remainingSec = dtMs / 1000;
        while (remainingSec > 1e-7) {
          const h = Math.min(remainingSec, maxSubStepSec);
          rk4Step(h);
          remainingSec -= h;

          if (overshootClamping) {
            const overshot =
              (startX < target && x > target) || (startX > target && x < target);
            if (overshot) {
              x = target;
              v = 0;
              done = true;
              cb?.(true, target);
              return { value: target, finished: true, leftoverMs: remainingSec * 1000 };
            }
          }

          if (
            Math.abs(x - target) <= restDisplacementThreshold &&
            Math.abs(v) <= restSpeedThreshold
          ) {
            x = target;
            v = 0;
            done = true;
            cb?.(true, target);
            return { value: target, finished: true, leftoverMs: remainingSec * 1000 };
          }
        }

        return { value: x, finished: false, leftoverMs: 0 };
      },
      cancel() {
        if (!done) {
          done = true;
          cb?.(false, x);
        }
      },
    };
  };

  const descriptor: AnimationDescriptor<number> & {
    createReversedInstance?: (target: number) => AnimationInstance<number>;
  } = {
    [REANIMATED_ANIMATION_BRAND]: true,
    kind: 'spring',
    spec: {
      kind: 'spring',
      toValue,
      mass,
      stiffness,
      damping,
      velocity: initialVelocity,
      restDisplacementThreshold,
      restSpeedThreshold,
      overshootClamping,
    },
    createInstance(): AnimationInstance<number> {
      return createSpringInstance(toValue, callback);
    },
    createReversedInstance(target: number): AnimationInstance<number> {
      return createSpringInstance(target);
    },
  };

  return descriptor as unknown as number;
}

export function withDecay(
  userConfig?: WithDecayConfig,
  callback?: AnimationCallback
): number {
  const velocityFactor =
    userConfig?.velocityFactor !== undefined && Number.isFinite(userConfig.velocityFactor)
      ? userConfig.velocityFactor
      : 1;
  const rawVel = userConfig?.velocity;
  const initialVelocity =
    rawVel !== undefined && Number.isFinite(rawVel) ? rawVel * velocityFactor : 0;
  const rawDecel = userConfig?.deceleration;
  const deceleration =
    rawDecel !== undefined && Number.isFinite(rawDecel)
      ? Math.min(0.9999, Math.max(0.1, rawDecel))
      : 0.998;
  const clampBounds = userConfig?.clamp;

  const createDecayInstance = (cb?: AnimationCallback): AnimationInstance<number> => {
    let x0 = 0;
    let x = 0;
    let elapsedMs = 0;
    let done = false;
    const lnDecel = Math.log(deceleration);

    return {
      kind: 'decay',
      start(currentValue: number) {
        x0 = Number.isFinite(currentValue) ? currentValue : 0;
        x = x0;
        elapsedMs = 0;
        done = false;
      },
      step(dtMs: number) {
        if (done) {
          return { value: x, finished: true, leftoverMs: dtMs };
        }
        if (Math.abs(initialVelocity) < 1e-3 || dtMs < 0) {
          done = true;
          cb?.(true, x);
          return { value: x, finished: true, leftoverMs: Math.max(0, dtMs) };
        }
        elapsedMs += dtMs;
        const factor = Math.pow(deceleration, elapsedMs);
        const currentVel = initialVelocity * factor;
        x = x0 + (initialVelocity * (factor - 1)) / (1000 * lnDecel);

        if (clampBounds && clampBounds.length === 2) {
          const [minVal, maxVal] = clampBounds;
          if (x <= minVal) {
            x = minVal;
            done = true;
            cb?.(true, x);
            return { value: x, finished: true, leftoverMs: 0 };
          }
          if (x >= maxVal) {
            x = maxVal;
            done = true;
            cb?.(true, x);
            return { value: x, finished: true, leftoverMs: 0 };
          }
        }

        if (Math.abs(currentVel) < 1.0) {
          done = true;
          cb?.(true, x);
          return { value: x, finished: true, leftoverMs: 0 };
        }
        return { value: x, finished: false, leftoverMs: 0 };
      },
      cancel() {
        if (!done) {
          done = true;
          cb?.(false, x);
        }
      },
    };
  };

  const descriptor: AnimationDescriptor<number> = {
    [REANIMATED_ANIMATION_BRAND]: true,
    kind: 'decay',
    spec: {
      kind: 'decay',
      velocity: initialVelocity,
      deceleration,
      clamp: clampBounds,
    },
    createInstance(): AnimationInstance<number> {
      return createDecayInstance(callback);
    },
  };

  return descriptor as unknown as number;
}

function toAnimInstance<T>(valueOrDesc: T | AnimationDescriptor<T>): AnimationInstance<T> {
  if (isAnimationDescriptor(valueOrDesc)) {
    return valueOrDesc.createInstance();
  }
  const instantVal = valueOrDesc;
  let done = false;
  return {
    kind: 'instant',
    start() {
      done = false;
    },
    step(dtMs: number) {
      done = true;
      return { value: instantVal, finished: true, leftoverMs: dtMs };
    },
    cancel() {
      done = true;
    },
  };
}

export function withSequence<T = number>(...animations: T[]): T {
  const descriptor: AnimationDescriptor<T> = {
    [REANIMATED_ANIMATION_BRAND]: true,
    kind: 'sequence',
    createInstance(): AnimationInstance<T> {
      let index = 0;
      let currentInst: AnimationInstance<T> | null = null;
      let currentVal: T = undefined as unknown as T;
      let done = false;

      return {
        kind: 'sequence',
        start(initialValue: T, nowMs: number) {
          index = 0;
          currentVal = initialValue;
          done = animations.length === 0;
          if (!done) {
            currentInst = toAnimInstance(animations[0]! as unknown as T | AnimationDescriptor<T>);
            currentInst.start(currentVal, nowMs);
          }
        },
        step(dtMs: number, nowMs: number) {
          if (done || !currentInst) {
            return { value: currentVal, finished: true, leftoverMs: dtMs };
          }
          let remainingMs = dtMs;
          while (currentInst && !done) {
            const res = currentInst.step(remainingMs, nowMs);
            currentVal = res.value;
            if (!res.finished) {
              return { value: currentVal, finished: false, leftoverMs: 0 };
            }
            remainingMs = res.leftoverMs;
            index += 1;
            if (index >= animations.length) {
              done = true;
              currentInst = null;
              return { value: currentVal, finished: true, leftoverMs: remainingMs };
            }
            currentInst = toAnimInstance(animations[index]! as unknown as T | AnimationDescriptor<T>);
            currentInst.start(currentVal, nowMs);
            if (remainingMs <= 0) {
              return { value: currentVal, finished: false, leftoverMs: 0 };
            }
          }
          return { value: currentVal, finished: true, leftoverMs: remainingMs };
        },
        cancel() {
          if (!done) {
            done = true;
            currentInst?.cancel();
            currentInst = null;
          }
        },
      };
    },
  };
  return descriptor as unknown as T;
}

export function withDelay<T = number>(delayMs: number, delayedAnimation: T): T {
  const safeDelay = Math.max(0, Number.isFinite(delayMs) ? delayMs : 0);
  const descriptor: AnimationDescriptor<T> = {
    [REANIMATED_ANIMATION_BRAND]: true,
    kind: 'delay',
    createInstance(): AnimationInstance<T> {
      let elapsedDelay = 0;
      let startedInner = false;
      let inner: AnimationInstance<T> | null = null;
      let currentVal: T = undefined as unknown as T;
      let done = false;

      return {
        kind: 'delay',
        start(initialValue: T, nowMs: number) {
          elapsedDelay = 0;
          startedInner = false;
          currentVal = initialValue;
          done = false;
          inner = toAnimInstance(delayedAnimation as unknown as T | AnimationDescriptor<T>);
          if (safeDelay === 0) {
            startedInner = true;
            inner.start(currentVal, nowMs);
          }
        },
        step(dtMs: number, nowMs: number) {
          if (done || !inner) {
            return { value: currentVal, finished: true, leftoverMs: dtMs };
          }
          let remainingMs = dtMs;
          if (!startedInner) {
            elapsedDelay += remainingMs;
            if (elapsedDelay < safeDelay) {
              return { value: currentVal, finished: false, leftoverMs: 0 };
            }
            remainingMs = elapsedDelay - safeDelay;
            startedInner = true;
            inner.start(currentVal, nowMs);
            if (remainingMs <= 0) {
              return { value: currentVal, finished: false, leftoverMs: 0 };
            }
          }
          const res = inner.step(remainingMs, nowMs);
          currentVal = res.value;
          if (res.finished) done = true;
          return res;
        },
        cancel() {
          if (!done) {
            done = true;
            inner?.cancel();
            inner = null;
          }
        },
      };
    },
  };
  return descriptor as unknown as T;
}

export function withRepeat<T = number>(
  animation: T,
  numberOfReps = 2,
  reverse = false,
  callback?: AnimationCallback
): T {
  const descriptor: AnimationDescriptor<T> = {
    [REANIMATED_ANIMATION_BRAND]: true,
    kind: 'repeat',
    createInstance(): AnimationInstance<T> {
      const infinite = numberOfReps <= 0;
      let completedReps = 0;
      let startAnchor: T = undefined as unknown as T;
      let currentVal: T = undefined as unknown as T;
      let inner: AnimationInstance<T> | null = null;
      let done = false;

      const startRep = (repIndex: number, nowMs: number) => {
        if (reverse && repIndex % 2 === 1) {
          const desc = animation as unknown as {
            createReversedInstance?: (target: T) => AnimationInstance<T>;
          };
          if (desc && typeof desc.createReversedInstance === 'function') {
            inner = desc.createReversedInstance(startAnchor);
          } else if (typeof startAnchor === 'number') {
            inner = toAnimInstance(
              withTiming(startAnchor, { duration: 300 }) as unknown as T | AnimationDescriptor<T>
            );
          } else {
            inner = toAnimInstance(animation as unknown as T | AnimationDescriptor<T>);
          }
        } else {
          inner = toAnimInstance(animation as unknown as T | AnimationDescriptor<T>);
        }
        inner.start(currentVal, nowMs);
      };

      return {
        kind: 'repeat',
        start(initialValue: T, nowMs: number) {
          startAnchor = initialValue;
          currentVal = initialValue;
          completedReps = 0;
          done = false;
          startRep(0, nowMs);
        },
        step(dtMs: number, nowMs: number) {
          if (done || !inner) {
            return { value: currentVal, finished: true, leftoverMs: dtMs };
          }
          let remainingMs = dtMs;
          let guard = 0;
          while (inner && !done && guard < 16) {
            guard++;
            const res = inner.step(remainingMs, nowMs);
            currentVal = res.value;
            if (!res.finished) {
              return { value: currentVal, finished: false, leftoverMs: 0 };
            }
            completedReps += 1;
            remainingMs = res.leftoverMs;
            if (!infinite && completedReps >= numberOfReps) {
              done = true;
              inner = null;
              callback?.(true, currentVal as unknown as number | string);
              return { value: currentVal, finished: true, leftoverMs: remainingMs };
            }
            startRep(completedReps, nowMs);
            if (remainingMs <= 0) {
              return { value: currentVal, finished: false, leftoverMs: 0 };
            }
          }
          return { value: currentVal, finished: false, leftoverMs: 0 };
        },
        cancel() {
          if (!done) {
            done = true;
            inner?.cancel();
            inner = null;
            callback?.(false, currentVal as unknown as number | string);
          }
        },
      };
    },
  };
  return descriptor as unknown as T;
}

// ============================================================================
// SharedValue Implementation & cancelAnimation
// ============================================================================

export interface SharedValueAnimationMeta {
  fromValue: unknown;
  spec: DeclarativeAnimationSpec;
  startTimeMs: number;
}

const sharedValueCancelMap = new WeakMap<SharedValue<any>, () => void>();
const sharedValueAnimMetaMap = new WeakMap<SharedValue<any>, SharedValueAnimationMeta | null>();
const sharedValueCancelHooks = new WeakMap<SharedValue<any>, Set<() => unknown>>();
const sharedValueAnimListeners = new WeakMap<
  SharedValue<any>,
  Set<(meta: SharedValueAnimationMeta | null) => void>
>();
const sharedValueDirectSetters = new WeakMap<SharedValue<any>, (val: unknown) => void>();

export function getSharedValueAnimationMeta(
  sv: SharedValue<any>
): SharedValueAnimationMeta | null {
  return sharedValueAnimMetaMap.get(sv) ?? null;
}

export function registerSharedValueCancelHook(
  sv: SharedValue<any>,
  hook: () => unknown
): () => void {
  let set = sharedValueCancelHooks.get(sv);
  if (!set) {
    set = new Set();
    sharedValueCancelHooks.set(sv, set);
  }
  set.add(hook);
  return () => {
    set?.delete(hook);
  };
}

export function subscribeSharedValueAnimation(
  sv: SharedValue<any>,
  listener: (meta: SharedValueAnimationMeta | null) => void
): () => void {
  let set = sharedValueAnimListeners.get(sv);
  if (!set) {
    set = new Set();
    sharedValueAnimListeners.set(sv, set);
  }
  set.add(listener);
  return () => {
    set?.delete(listener);
  };
}

export function makeMutable<T>(initialValue: T): SharedValue<T> {
  let currentValue: T = initialValue;
  let activeAnim: AnimationInstance<T> | null = null;
  const listeners = new Set<(val: T) => void>();

  const notify = () => {
    for (const listener of Array.from(listeners)) {
      listener(currentValue);
    }
  };

  const emitAnimMeta = (meta: SharedValueAnimationMeta | null) => {
    sharedValueAnimMetaMap.set(sv, meta);
    const animListeners = sharedValueAnimListeners.get(sv);
    if (animListeners) {
      for (const l of Array.from(animListeners)) {
        l(meta);
      }
    }
  };

  const driver: ActiveSharedValueDriver = {
    tick(dtMs: number, nowMs: number) {
      if (!activeAnim) return;
      const res = activeAnim.step(dtMs, nowMs);
      const changed = !Object.is(currentValue, res.value);
      currentValue = res.value;
      if (res.finished) {
        activeAnim = null;
        emitAnimMeta(null);
      }
      if (changed) {
        notify();
      }
    },
    hasActiveAnimation() {
      return activeAnim !== null;
    },
  };

  const cancelCurrent = (explicitCancel: boolean) => {
    const hadActive = activeAnim !== null;
    if (activeAnim) {
      const anim = activeAnim;
      activeAnim = null;
      activeDrivers.delete(driver);
      anim.cancel();
    }
    if (explicitCancel || hadActive) {
      const hooks = sharedValueCancelHooks.get(sv);
      if (hooks && hooks.size > 0) {
        for (const hook of Array.from(hooks)) {
          const frozenVal = hook();
          if (typeof frozenVal === 'number' && Number.isFinite(frozenVal)) {
            currentValue = frozenVal as unknown as T;
          }
        }
      }
      emitAnimMeta(null);
    }
  };

  const setInternal = (next: T | AnimationDescriptor<T>) => {
    cancelCurrent(false);
    if (isAnimationDescriptor(next)) {
      activeAnim = next.createInstance();
      activeAnim.start(currentValue, clockNowMs);
      activeDrivers.add(driver);
      if (next.spec) {
        emitAnimMeta({
          fromValue: currentValue,
          spec: next.spec,
          startTimeMs: clockNowMs,
        });
      }
      return;
    }
    const changed = !Object.is(currentValue, next);
    currentValue = next;
    if (changed) {
      notify();
    }
  };

  const sv: SharedValue<T> = {
    [REANIMATED_SHARED_VALUE_BRAND]: true,
    get value(): T {
      trackRead(sv);
      return currentValue;
    },
    set value(next: T) {
      setInternal(next as T | AnimationDescriptor<T>);
    },
    get(): T {
      trackRead(sv);
      return currentValue;
    },
    set(next: T | AnimationDescriptor<T>): void {
      setInternal(next);
    },
    addListener(listener: (value: T) => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    removeListener(listener: (value: T) => void): void {
      listeners.delete(listener);
    },
    modify(modifier: (value: T) => T): void {
      setInternal(modifier(currentValue));
    },
  };

  sharedValueCancelMap.set(sv, () => cancelCurrent(true));
  sharedValueAnimMetaMap.set(sv, null);
  sharedValueDirectSetters.set(sv, (val: unknown) => {
    currentValue = val as T;
  });
  return sv;
}

export function cancelAnimation<T>(sharedValue: SharedValue<T>): void {
  const cancel = sharedValueCancelMap.get(sharedValue);
  if (cancel) cancel();
}

// ============================================================================
// React Hooks: useSharedValue, useDerivedValue, useAnimatedStyle
// ============================================================================

function isInsideReactRender(): boolean {
  const internals = (
    React as unknown as {
      __CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE?: {
        H?: { useState?: (...args: unknown[]) => unknown } | null;
      };
    }
  ).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
  const dispatcher = internals?.H;
  if (!dispatcher || typeof dispatcher.useState !== 'function') {
    return false;
  }
  return dispatcher.useState.name !== 'throwInvalidHookError';
}

export function useSharedValue<T>(initialValue: T): SharedValue<T> {
  if (!isInsideReactRender()) {
    return makeMutable(initialValue);
  }
  const ref = useRef<SharedValue<T> | null>(null);
  if (ref.current === null) {
    ref.current = makeMutable(initialValue);
  }
  return ref.current;
}

export function useDerivedValue<T>(updater: () => T, deps?: readonly unknown[]): DerivedValue<T> {
  const createDerived = (): {
    derived: SharedValue<T>;
    rebind: (fn: () => T) => void;
    cleanup: () => void;
  } => {
    let unsubs: Array<() => void> = [];
    let currentUpdater = updater;
    const { result: initialResult, deps: initialDeps } = runWithTracking(() => currentUpdater());
    const derived = makeMutable<T>(initialResult);

    const recompute = () => {
      const { result, deps: nextDeps } = runWithTracking(() => currentUpdater());
      bindDeps(nextDeps);
      derived.set(result);
    };

    const bindDeps = (tracked: Set<SharedValue<any>>) => {
      for (const u of unsubs) u();
      unsubs = [];
      for (const sv of tracked) {
        unsubs.push(sv.addListener(recompute));
      }
    };

    bindDeps(initialDeps);

    return {
      derived,
      rebind(fn: () => T) {
        currentUpdater = fn;
        recompute();
      },
      cleanup() {
        for (const u of unsubs) u();
        unsubs = [];
      },
    };
  };

  if (!isInsideReactRender()) {
    return createDerived().derived;
  }

  const holderRef = useRef<ReturnType<typeof createDerived> | null>(null);
  if (holderRef.current === null) {
    holderRef.current = createDerived();
  } else if (deps !== undefined) {
    holderRef.current.rebind(updater);
  }

  useEffect(() => {
    return () => {
      holderRef.current?.cleanup();
    };
  }, []);

  return holderRef.current.derived;
}

function createAnimatedStyleHandle(updater: () => Record<string, unknown>): ReanimatedStyleHandle {
  let currentUpdater = updater;
  let unsubs: Array<() => void> = [];
  let trackedDeps = new Set<SharedValue<any>>();
  const listeners = new Set<() => void>();
  let latestStyle: Record<string, unknown> = {};

  const notify = () => {
    for (const listener of Array.from(listeners)) {
      listener();
    }
  };

  const evaluate = (): Record<string, unknown> => {
    const { result, deps } = runWithTracking(() => currentUpdater());
    trackedDeps = deps;
    latestStyle = result && typeof result === 'object' ? { ...result } : {};
    for (const u of unsubs) u();
    unsubs = [];
    for (const sv of deps) {
      unsubs.push(
        sv.addListener(() => {
          const next = runWithTracking(() => currentUpdater());
          trackedDeps = next.deps;
          latestStyle = next.result && typeof next.result === 'object' ? { ...next.result } : {};
          syncOwnProperties();
          notify();
        })
      );
    }
    syncOwnProperties();
    return latestStyle;
  };

  const handle: ReanimatedStyleHandle = {
    [REANIMATED_STYLE_BRAND]: true,
    evaluate() {
      const { result } = runWithTracking(() => currentUpdater());
      latestStyle = result && typeof result === 'object' ? { ...result } : {};
      syncOwnProperties();
      return { ...latestStyle };
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    dispose() {
      for (const u of unsubs) u();
      unsubs = [];
      listeners.clear();
    },
  };

  const RESERVED_KEYS = new Set<string>([
    REANIMATED_STYLE_BRAND,
    'evaluate',
    'subscribe',
    'dispose',
  ]);

  const syncOwnProperties = () => {
    for (const key of Object.keys(handle)) {
      if (!RESERVED_KEYS.has(key) && !(key in latestStyle)) {
        delete handle[key];
      }
    }
    for (const [k, v] of Object.entries(latestStyle)) {
      if (!RESERVED_KEYS.has(k)) {
        handle[k] = v;
      }
    }
  };

  evaluate();

  // Attach internal updater setter & dependency inspector for compositor graph compilation
  Object.defineProperty(handle, '__setUpdater', {
    value: (fn: () => Record<string, unknown>) => {
      currentUpdater = fn;
      evaluate();
    },
    enumerable: false,
    configurable: true,
  });
  Object.defineProperty(handle, '__getDeps', {
    value: () => Array.from(trackedDeps),
    enumerable: false,
    configurable: true,
  });
  Object.defineProperty(handle, '__getUpdater', {
    value: () => currentUpdater,
    enumerable: false,
    configurable: true,
  });

  return handle;
}

export function getReanimatedStyleDeps(handle: ReanimatedStyleHandle): SharedValue<any>[] {
  const getter = (handle as unknown as { __getDeps?: () => SharedValue<any>[] }).__getDeps;
  return typeof getter === 'function' ? getter() : [];
}

export function useAnimatedStyle<T extends Record<string, unknown>>(
  updater: () => T,
  _deps?: readonly unknown[]
): T {
  if (!isInsideReactRender()) {
    return createAnimatedStyleHandle(updater) as unknown as T;
  }

  const handleRef = useRef<ReanimatedStyleHandle | null>(null);
  if (handleRef.current === null) {
    handleRef.current = createAnimatedStyleHandle(updater);
  } else {
    (
      handleRef.current as unknown as { __setUpdater?: (fn: () => Record<string, unknown>) => void }
    ).__setUpdater?.(updater);
  }

  useEffect(() => {
    return () => {
      handleRef.current?.dispose();
    };
  }, []);

  return handleRef.current as unknown as T;
}

export function useAnimatedProps<T extends Record<string, unknown>>(
  updater: () => T,
  deps?: readonly unknown[]
): T {
  return useAnimatedStyle(updater, deps);
}

// ============================================================================
// Worklet Helpers: runOnJS / runOnUI
// ============================================================================

export function runOnJS<A extends unknown[], R>(fn: (...args: A) => R): (...args: A) => R {
  return (...args: A) => fn(...args);
}

export function runOnUI<A extends unknown[], R>(fn: (...args: A) => R): (...args: A) => R {
  return (...args: A) => fn(...args);
}

// ============================================================================
// Animated Components (View, Text, Image, ScrollView, createAnimatedComponent)
// ============================================================================

function collectStyleHandles(styleProp: unknown, out: ReanimatedStyleHandle[] = []): ReanimatedStyleHandle[] {
  if (!styleProp) return out;
  if (Array.isArray(styleProp)) {
    for (const item of styleProp) {
      collectStyleHandles(item, out);
    }
    return out;
  }
  if (isReanimatedStyleHandle(styleProp)) {
    out.push(styleProp);
  }
  return out;
}

export function createAnimatedComponent<P extends Record<string, any>>(
  Component: React.ComponentType<P> | string | undefined
): React.ComponentType<P> {
  const SafeComponent: React.ComponentType<P> | string = Component ?? 'View';
  // Zero main-thread React `setTick` re-renders: animated styles & transforms are
  // subscribed directly on the host SceneNode / native compositor presentation tree
  // and updated off the React reconciliation path at 120Hz.
  const AnimatedComponent: React.FC<P> = (props: P) => {
    const animatedPropsHandle = isReanimatedStyleHandle(props.animatedProps)
      ? props.animatedProps
      : null;

    if (animatedPropsHandle) {
      const { animatedProps: _ignored, ...rest } = props;
      const evaluated = animatedPropsHandle.evaluate();
      return React.createElement(SafeComponent as any, { ...rest, ...evaluated });
    }
    return React.createElement(SafeComponent as any, props);
  };
  AnimatedComponent.displayName = `Animated(${typeof SafeComponent === 'string' ? SafeComponent : SafeComponent.displayName || SafeComponent.name || 'Component'})`;
  return AnimatedComponent;
}

export function clamp(value: number, lowerBound: number, upperBound: number): number {
  return Math.min(Math.max(value, lowerBound), upperBound);
}

export function useAnimatedRef<T = any>(): { current: T | null } {
  return useRef<T | null>(null);
}

export function useScrollViewOffset(_ref?: { current: any }): SharedValue<number> {
  return useSharedValue(0);
}

export function useReducedMotion(): boolean {
  return false;
}

export function useAnimatedScrollHandler(
  handlers:
    | ((event: any, ctx?: Record<string, unknown>) => void)
    | {
        onScroll?: (event: any, ctx?: Record<string, unknown>) => void;
        onBeginDrag?: (event: any, ctx?: Record<string, unknown>) => void;
        onEndDrag?: (event: any, ctx?: Record<string, unknown>) => void;
        onMomentumBegin?: (event: any, ctx?: Record<string, unknown>) => void;
        onMomentumEnd?: (event: any, ctx?: Record<string, unknown>) => void;
      },
  _deps?: readonly unknown[]
): (event: any) => void {
  const ctxRef = React.useRef<Record<string, unknown>>({});
  return (event: any) => {
    const payload = event?.nativeEvent ?? event;
    if (typeof handlers === 'function') {
      handlers(payload, ctxRef.current);
    } else if (handlers && typeof handlers.onScroll === 'function') {
      handlers.onScroll(payload, ctxRef.current);
    }
  };
}

export function scrollTo(
  animatedRef: { current: any } | null | undefined,
  x: number,
  y: number,
  animated = true
): void {
  const target = animatedRef?.current;
  if (target && typeof target.scrollTo === 'function') {
    target.scrollTo({ x, y, animated });
  }
}

export function useAnimatedReaction<T>(
  prepare: () => T,
  react: (prepared: T, previous: T | null) => void,
  deps?: readonly unknown[]
): void {
  if (!isInsideReactRender()) {
    const { result } = runWithTracking(prepare);
    react(result, null);
    return;
  }

  const prepareRef = useRef(prepare);
  const reactRef = useRef(react);
  prepareRef.current = prepare;
  reactRef.current = react;

  const prevRef = useRef<T | null>(null);
  const initializedRef = useRef(false);

  useEffect(() => {
    let unsubs: Array<() => void> = [];

    const evaluate = () => {
      for (const u of unsubs) u();
      unsubs = [];
      const { result, deps: trackedDeps } = runWithTracking(() => prepareRef.current());
      const prev = initializedRef.current ? prevRef.current : null;
      if (!initializedRef.current || !Object.is(result, prevRef.current)) {
        initializedRef.current = true;
        prevRef.current = result;
        reactRef.current(result, prev);
      }
      for (const sv of trackedDeps) {
        unsubs.push(sv.addListener(evaluate));
      }
    };

    evaluate();
    return () => {
      for (const u of unsubs) u();
      unsubs = [];
    };
  }, deps ?? []);
}

export interface ReanimatedHandlerResult<TContext extends Record<string, unknown> = Record<string, unknown>> {
  context: TContext;
  doDependenciesDiffer: boolean;
  useWeb: boolean;
}

export function useHandler<
  T,
  TContext extends Record<string, unknown> = Record<string, unknown>,
>(handlers: T, dependencies?: readonly unknown[]): ReanimatedHandlerResult<TContext> {
  if (!isInsideReactRender()) {
    return {
      context: {} as TContext,
      doDependenciesDiffer: true,
      useWeb: false,
    };
  }

  const contextRef = useRef<TContext>({} as TContext);
  const prevDepsRef = useRef<readonly unknown[] | undefined>(undefined);
  const prevHandlersRef = useRef<T | undefined>(undefined);

  let doDependenciesDiffer = false;
  if (dependencies === undefined) {
    doDependenciesDiffer = prevHandlersRef.current !== handlers;
  } else if (
    prevDepsRef.current === undefined ||
    prevDepsRef.current.length !== dependencies.length
  ) {
    doDependenciesDiffer = true;
  } else {
    for (let i = 0; i < dependencies.length; i++) {
      if (!Object.is(prevDepsRef.current[i], dependencies[i])) {
        doDependenciesDiffer = true;
        break;
      }
    }
  }

  prevDepsRef.current = dependencies;
  prevHandlersRef.current = handlers;

  return {
    context: contextRef.current,
    doDependenciesDiffer,
    useWeb: false,
  };
}

export interface ReanimatedEventHandler<T extends object = Record<string, unknown>> {
  (event: T): void;
  registerForEvents: (viewTag: number, fallbackEventName?: string) => void;
  unregisterFromEvents: (viewTag: number) => void;
  workletEventHandler: {
    registerForEvents: (viewTag: number, fallbackEventName?: string) => void;
    unregisterFromEvents: (viewTag: number) => void;
    updateWorklet: (worklet: unknown) => void;
  };
}

function attachEventHandlerMethods<T extends object>(
  fn: (event: T) => void
): ReanimatedEventHandler<T> {
  const noop = () => {};
  const annotated = fn as ReanimatedEventHandler<T>;
  annotated.registerForEvents = noop;
  annotated.unregisterFromEvents = noop;
  annotated.workletEventHandler = {
    registerForEvents: noop,
    unregisterFromEvents: noop,
    updateWorklet: noop,
  };
  return annotated;
}

export function useEvent<T extends object = Record<string, unknown>>(
  handler: (event: T) => void,
  _eventNames?: readonly string[],
  _rebuild?: boolean
): ReanimatedEventHandler<T> {
  if (!isInsideReactRender()) {
    return attachEventHandlerMethods((event: T) => {
      handler(event);
    });
  }

  const handlerRef = useRef(handler);
  handlerRef.current = handler;

  const stableCallbackRef = useRef<ReanimatedEventHandler<T> | null>(null);
  if (stableCallbackRef.current === null) {
    stableCallbackRef.current = attachEventHandlerMethods((event: T) => {
      handlerRef.current(event);
    });
  }

  return stableCallbackRef.current;
}

function createLayoutAnimationBuilder(name: string) {
  const builder: Record<string, unknown> = {
    name,
    duration(_ms?: number) { return builder; },
    delay(_ms?: number) { return builder; },
    easing(_fn?: unknown) { return builder; },
    springify(_damping?: number) { return builder; },
    damping(_v?: number) { return builder; },
    stiffness(_v?: number) { return builder; },
    mass(_v?: number) { return builder; },
    overshootClamping(_v?: boolean) { return builder; },
    restDisplacementThreshold(_v?: number) { return builder; },
    restSpeedThreshold(_v?: number) { return builder; },
    withInitialValues(_v?: Record<string, unknown>) { return builder; },
    withCallback(_cb?: (finished: boolean) => void) { return builder; },
    randomDelay() { return builder; },
    reduceMotion(_mode?: unknown) { return builder; },
    build() { return () => ({ initialValues: {}, animations: {} }); },
  };
  return builder;
}

export const FadeIn = createLayoutAnimationBuilder('FadeIn');
export const FadeOut = createLayoutAnimationBuilder('FadeOut');
export const FadeInDown = createLayoutAnimationBuilder('FadeInDown');
export const FadeInUp = createLayoutAnimationBuilder('FadeInUp');
export const FadeOutDown = createLayoutAnimationBuilder('FadeOutDown');
export const FadeOutUp = createLayoutAnimationBuilder('FadeOutUp');
export const SlideInRight = createLayoutAnimationBuilder('SlideInRight');
export const SlideOutRight = createLayoutAnimationBuilder('SlideOutRight');
export const SlideInLeft = createLayoutAnimationBuilder('SlideInLeft');
export const SlideOutLeft = createLayoutAnimationBuilder('SlideOutLeft');
export const SlideInUp = createLayoutAnimationBuilder('SlideInUp');
export const SlideInDown = createLayoutAnimationBuilder('SlideInDown');
export const SlideOutUp = createLayoutAnimationBuilder('SlideOutUp');
export const SlideOutDown = createLayoutAnimationBuilder('SlideOutDown');
export const ZoomIn = createLayoutAnimationBuilder('ZoomIn');
export const ZoomOut = createLayoutAnimationBuilder('ZoomOut');
export const Layout = createLayoutAnimationBuilder('Layout');
export const LinearTransition = createLayoutAnimationBuilder('LinearTransition');
export const CurvedTransition = createLayoutAnimationBuilder('CurvedTransition');
export const SequencedTransition = createLayoutAnimationBuilder('SequencedTransition');

export const AnimatedView = createAnimatedComponent('View');
export const AnimatedText = createAnimatedComponent('Text');
export const AnimatedImage = createAnimatedComponent('Image');
export const AnimatedScrollView = createAnimatedComponent('ScrollView');

export function addWhitelistedUIProps(_props: Record<string, boolean>): void {}
export function addWhitelistedNativeProps(_props: Record<string, boolean>): void {}

// ============================================================================
// Reanimated 4 CSS Transitions & Keyframes Evaluator
// ============================================================================

export type CSSAnimationKeyframes = Record<string, Record<string, unknown>>;

export interface CSSTransitionSpec {
  transitionProperty?: string | string[];
  transitionDuration?: number | string;
  transitionDelay?: number | string;
  transitionTimingFunction?: string;
}

export interface CSSAnimationSpec {
  animationName: CSSAnimationKeyframes;
  animationDuration?: number | string;
  animationDelay?: number | string;
  animationTimingFunction?: string;
  animationIterationCount?: number | 'infinite';
  animationDirection?: 'normal' | 'reverse' | 'alternate' | 'alternate-reverse';
}

export function parseCSSTimeMs(value: number | string | undefined, fallback = 300): number {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.max(0, value);
  if (typeof value === 'string') {
    const trimmed = value.trim().toLowerCase();
    if (trimmed.endsWith('ms')) {
      const n = Number(trimmed.slice(0, -2));
      return Number.isFinite(n) ? Math.max(0, n) : fallback;
    }
    if (trimmed.endsWith('s')) {
      const n = Number(trimmed.slice(0, -1));
      return Number.isFinite(n) ? Math.max(0, n * 1000) : fallback;
    }
    const n = Number(trimmed);
    if (Number.isFinite(n)) return Math.max(0, n);
  }
  return fallback;
}

export function resolveCSSTimingFunction(name?: string): (t: number) => number {
  const key = (name ?? 'ease').trim().toLowerCase();
  if (key === 'linear') return (t) => t;
  if (key === 'ease-in') return (t) => t * t * t;
  if (key === 'ease-out') return (t) => 1 - Math.pow(1 - t, 3);
  if (key === 'ease-in-out') return (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
  const cubic = /^cubic-bezier\(\s*([\d.-]+)\s*,\s*([\d.-]+)\s*,\s*([\d.-]+)\s*,\s*([\d.-]+)\s*\)$/.exec(key);
  if (cubic) {
    const x1 = Math.min(1, Math.max(0, Number(cubic[1])));
    const y1 = Number(cubic[2]);
    const x2 = Math.min(1, Math.max(0, Number(cubic[3])));
    const y2 = Number(cubic[4]);
    const sample = (a: number, b: number, u: number) =>
      ((1 - 3 * b + 3 * a) * u + (3 * b - 6 * a)) * u * u + 3 * a * u;
    const sampleDeriv = (a: number, b: number, u: number) =>
      (3 * (1 - 3 * b + 3 * a) * u + 2 * (3 * b - 6 * a)) * u + 3 * a;
    return (t) => {
      if (t <= 0) return 0;
      if (t >= 1) return 1;
      let u = t;
      for (let i = 0; i < 6; i++) {
        const err = sample(x1, x2, u) - t;
        if (Math.abs(err) < 1e-6) break;
        const d = sampleDeriv(x1, x2, u);
        if (Math.abs(d) < 1e-6) break;
        u = Math.min(1, Math.max(0, u - err / d));
      }
      let lo = 0;
      let hi = 1;
      if (Math.abs(sample(x1, x2, u) - t) > 1e-5) {
        u = t;
        for (let i = 0; i < 16; i++) {
          const x = sample(x1, x2, u);
          if (Math.abs(x - t) < 1e-6) break;
          if (x < t) lo = u;
          else hi = u;
          u = (lo + hi) * 0.5;
        }
      }
      return sample(y1, y2, u);
    };
  }
  // CSS `ease` approximation
  return (t) => 1 - Math.pow(1 - t, 2.2);
}

export function evaluateCSSTransitionStyle(
  fromStyle: Record<string, unknown>,
  toStyle: Record<string, unknown>,
  spec: CSSTransitionSpec,
  elapsedMs: number
): Record<string, unknown> {
  const delayMs = parseCSSTimeMs(spec.transitionDelay, 0);
  const durationMs = parseCSSTimeMs(spec.transitionDuration, 300);
  const easing = resolveCSSTimingFunction(spec.transitionTimingFunction);
  const propList = spec.transitionProperty
    ? Array.isArray(spec.transitionProperty)
      ? spec.transitionProperty
      : spec.transitionProperty.split(',').map((s) => s.trim())
    : ['all'];
  const allowAll = propList.includes('all');

  const rawT =
    durationMs <= 0
      ? elapsedMs >= delayMs
        ? 1
        : 0
      : Math.min(1, Math.max(0, (elapsedMs - delayMs) / durationMs));
  const eased = easing(rawT);

  const out: Record<string, unknown> = { ...toStyle };
  for (const key of Object.keys(toStyle)) {
    if (!allowAll && !propList.includes(key)) continue;
    const a = fromStyle[key];
    const b = toStyle[key];
    if (typeof a === 'number' && typeof b === 'number' && Number.isFinite(a) && Number.isFinite(b)) {
      out[key] = a + (b - a) * eased;
    }
  }
  return out;
}

function parseKeyframeOffset(key: string): number {
  const trimmed = key.trim().toLowerCase();
  if (trimmed === 'from') return 0;
  if (trimmed === 'to') return 1;
  if (trimmed.endsWith('%')) {
    const n = Number(trimmed.slice(0, -1));
    if (Number.isFinite(n)) return Math.min(1, Math.max(0, n / 100));
  }
  return 0;
}

export function evaluateCSSKeyframesStyle(
  spec: CSSAnimationSpec,
  elapsedMs: number
): Record<string, unknown> {
  const delayMs = parseCSSTimeMs(spec.animationDelay, 0);
  const durationMs = Math.max(1, parseCSSTimeMs(spec.animationDuration, 1000));
  const easing = resolveCSSTimingFunction(spec.animationTimingFunction);
  const stops = Object.entries(spec.animationName)
    .map(([k, style]) => ({ offset: parseKeyframeOffset(k), style }))
    .sort((a, b) => a.offset - b.offset);

  if (stops.length === 0) return {};
  if (elapsedMs <= delayMs) return { ...stops[0]!.style };

  const activeMs = elapsedMs - delayMs;
  const maxIter = spec.animationIterationCount === 'infinite' ? Number.POSITIVE_INFINITY : Math.max(1, spec.animationIterationCount ?? 1);
  const rawCycle = activeMs / durationMs;
  const cycleIndex =
    rawCycle >= maxIter ? Math.max(0, Math.ceil(maxIter) - 1) : Math.floor(rawCycle);
  let p = rawCycle >= maxIter ? 1 : rawCycle - Math.floor(rawCycle);

  const dir = spec.animationDirection ?? 'normal';
  if (
    dir === 'reverse' ||
    (dir === 'alternate' && cycleIndex % 2 === 1) ||
    (dir === 'alternate-reverse' && cycleIndex % 2 === 0)
  ) {
    p = 1 - p;
  }

  let prev = stops[0]!;
  let next = stops[stops.length - 1]!;
  for (let i = 0; i < stops.length - 1; i++) {
    if (p >= stops[i]!.offset && p <= stops[i + 1]!.offset) {
      prev = stops[i]!;
      next = stops[i + 1]!;
      break;
    }
  }
  const span = Math.max(1e-6, next.offset - prev.offset);
  const localT = easing(Math.min(1, Math.max(0, (p - prev.offset) / span)));
  const out: Record<string, unknown> = { ...prev.style };
  for (const [k, v] of Object.entries(next.style)) {
    const a = prev.style[k];
    if (typeof a === 'number' && typeof v === 'number' && Number.isFinite(a) && Number.isFinite(v)) {
      out[k] = a + (v - a) * localT;
    } else if (localT >= 0.5) {
      out[k] = v;
    }
  }
  return out;
}

export interface ReanimatedCompositorGraphDescriptor {
  readonly layerId: number;
  readonly beginTimeSec: number;
  readonly properties: ReanimatedLayerProperty[];
  readonly ops: CommitAnimation[];
}

const STYLE_KEY_TO_COMPOSITOR_PROP: Readonly<Record<string, ReanimatedLayerProperty>> = {
  opacity: 'opacity',
  translateX: 'translateX',
  translateY: 'translateY',
  translateZ: 'translateZ',
  scale: 'scale',
  scaleX: 'scaleX',
  scaleY: 'scaleY',
  rotate: 'rotate',
  rotateX: 'rotateX',
  rotateY: 'rotateY',
  rotateZ: 'rotateZ',
  borderRadius: 'cornerRadius',
  width: 'width',
  height: 'height',
};

/**
 * Exports a declarative compositor-graph descriptor (`CommitAnimation[]` OPCM ops)
 * from a Reanimated `SharedValue` or `ReanimatedStyleHandle` by delegating to
 * `compileDeclarativeSpecToCommitOp` in `reanimated-compositor-graph.ts`.
 */
export function buildReanimatedCompositorGraphDescriptor(options: {
  layerId: number;
  beginTimeSec?: number;
  styleHandle?: ReanimatedStyleHandle;
  bindings?: ReadonlyArray<{
    sv: SharedValue<number>;
    property: ReanimatedLayerProperty;
    key?: string;
    additive?: boolean;
    mapping?: DeclarativeBindingMapping;
  }>;
}): ReanimatedCompositorGraphDescriptor {
  const beginTimeSec = options.beginTimeSec ?? 0;
  const ops: CommitAnimation[] = [];
  const properties: ReanimatedLayerProperty[] = [];

  if (options.bindings) {
    for (const binding of options.bindings) {
      const meta = getSharedValueAnimationMeta(binding.sv);
      if (!meta || typeof meta.fromValue !== 'number') continue;
      properties.push(binding.property);
      ops.push(
        compileDeclarativeSpecToCommitOp({
          layerId: options.layerId,
          key: binding.key ?? `reanimated:${options.layerId}:${binding.property}`,
          property: binding.property,
          fromValue: meta.fromValue,
          spec: meta.spec,
          beginTimeSec,
          additive: binding.additive,
          mapping: binding.mapping,
        }),
      );
    }
  }

  if (options.styleHandle && isReanimatedStyleHandle(options.styleHandle)) {
    const deps = getReanimatedStyleDeps(options.styleHandle);
    const evaluated = options.styleHandle.evaluate();
    const detectedProps: ReanimatedLayerProperty[] = [];
    for (const key of Object.keys(evaluated)) {
      if (key === 'transform' && Array.isArray(evaluated.transform)) {
        for (const t of evaluated.transform as Array<Record<string, unknown>>) {
          if (!t || typeof t !== 'object') continue;
          for (const tk of Object.keys(t)) {
            const mapped = STYLE_KEY_TO_COMPOSITOR_PROP[tk];
            if (mapped && !detectedProps.includes(mapped)) detectedProps.push(mapped);
          }
        }
      } else {
        const mapped = STYLE_KEY_TO_COMPOSITOR_PROP[key];
        if (mapped && !detectedProps.includes(mapped)) detectedProps.push(mapped);
      }
    }
    const count = Math.min(deps.length, detectedProps.length);
    for (let i = 0; i < count; i++) {
      const sv = deps[i]!;
      const prop = detectedProps[i]!;
      const meta = getSharedValueAnimationMeta(sv);
      if (!meta || typeof meta.fromValue !== 'number') continue;
      properties.push(prop);
      ops.push(
        compileDeclarativeSpecToCommitOp({
          layerId: options.layerId,
          key: `reanimated:${options.layerId}:${prop}`,
          property: prop,
          fromValue: meta.fromValue,
          spec: meta.spec,
          beginTimeSec,
        }),
      );
    }
  }

  return {
    layerId: options.layerId,
    beginTimeSec,
    properties,
    ops,
  };
}

export { compileDeclarativeSpecToCommitOp, resolveLayerTarget };
export type { DeclarativeBindingMapping, ReanimatedLayerProperty };

export const Animated = {
  View: AnimatedView,
  Text: AnimatedText,
  Image: AnimatedImage,
  ScrollView: AnimatedScrollView,
  createAnimatedComponent,
  addWhitelistedUIProps,
  addWhitelistedNativeProps,
};

export default Animated;
