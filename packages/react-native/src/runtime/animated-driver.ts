/**
 * React Native `Animated`, following RN 0.70's JavaScript-driven implementation
 * (Libraries/Animated: nodes/*, animations/*, AnimatedImplementation, AnimatedEvent, Easing,
 * SpringConfig, bezier and createAnimatedComponent).
 *
 * Animations read the clock and schedule frames through an `AnimationFrameDriver`, which is
 * `Date.now` + `requestAnimationFrame` by default (as in RN) and can be replaced, e.g. by
 * `createManualFrameDriver()` so tests and renders step frames deterministically.
 * `useNativeDriver: true` animations run on the same JavaScript path: the values they produce are
 * the ones RN's native driver produces, there is just no separate UI thread here.
 */

import React from 'react';
import { parseColorRGBA } from '../../../core/src/color.ts';

// ============================================================================
// Frame driver
// ============================================================================

export interface AnimationFrameDriver {
  /** Milliseconds, the clock RN animations read through `Date.now()`. */
  now(): number;
  requestAnimationFrame(callback: (timestamp: number) => void): number;
  cancelAnimationFrame(handle: number): void;
  setTimeout(callback: () => void, ms: number): number;
  clearTimeout(handle: number): void;
}

// RN's frame-based native timing config samples at 1000 / 60 ms (TimingAnimation.__getNativeAnimationConfig).
const RN_FRAME_DURATION_MS = 1000 / 60;

function createSystemFrameDriver(): AnimationFrameDriver {
  const g = globalThis as {
    requestAnimationFrame?: (cb: (t: number) => void) => number;
    cancelAnimationFrame?: (handle: number) => void;
  };
  const timers = new Map<number, ReturnType<typeof setTimeout>>();
  let nextHandle = 1;
  const schedule = (cb: () => void, ms: number) => {
    const handle = nextHandle++;
    timers.set(
      handle,
      setTimeout(() => {
        timers.delete(handle);
        cb();
      }, ms)
    );
    return handle;
  };
  const cancel = (handle: number) => {
    const t = timers.get(handle);
    if (t !== undefined) clearTimeout(t);
    timers.delete(handle);
  };
  return {
    now: () => Date.now(),
    requestAnimationFrame: (cb) =>
      g.requestAnimationFrame
        ? g.requestAnimationFrame(cb)
        : schedule(() => cb(Date.now()), RN_FRAME_DURATION_MS),
    cancelAnimationFrame: (handle) =>
      g.cancelAnimationFrame ? g.cancelAnimationFrame(handle) : cancel(handle),
    setTimeout: schedule,
    clearTimeout: cancel,
  };
}

export interface ManualFrameDriver extends AnimationFrameDriver {
  /** Advances the clock by one frame, firing due timeouts, then the frame callbacks queued before it. */
  advanceFrame(): void;
  /** Advances whole frames until at least `ms` have elapsed. */
  advance(ms: number): void;
  /** True while frame callbacks or timeouts are queued. */
  hasPendingWork(): boolean;
  /**
   * Steps frames until nothing is queued or `maxFrames` frames have run (an `Animated.loop` with
   * `iterations: -1` never idles). Returns whether it went idle and how many frames ran.
   */
  runUntilIdle(options: { maxFrames: number }): { idle: boolean; frames: number };
}

/** A virtual clock that only moves when stepped: deterministic frames for tests and renders. */
export function createManualFrameDriver(
  options: { startTimeMs?: number; frameMs?: number } = {}
): ManualFrameDriver {
  const frameMs = options.frameMs ?? RN_FRAME_DURATION_MS;
  let now = options.startTimeMs ?? 0;
  let nextHandle = 1;
  const frames = new Map<number, (t: number) => void>();
  const timeouts = new Map<number, { due: number; cb: () => void }>();

  const fireDueTimeouts = () => {
    for (;;) {
      let next: [number, { due: number; cb: () => void }] | undefined;
      for (const entry of timeouts) {
        if (entry[1].due <= now && (!next || entry[1].due < next[1].due)) next = entry;
      }
      if (!next) return;
      timeouts.delete(next[0]);
      next[1].cb();
    }
  };

  const driver: ManualFrameDriver = {
    now: () => now,
    requestAnimationFrame(cb) {
      const handle = nextHandle++;
      frames.set(handle, cb);
      return handle;
    },
    cancelAnimationFrame(handle) {
      frames.delete(handle);
    },
    setTimeout(cb, ms) {
      const handle = nextHandle++;
      timeouts.set(handle, { due: now + Math.max(0, ms), cb });
      return handle;
    },
    clearTimeout(handle) {
      timeouts.delete(handle);
    },
    advanceFrame() {
      now += frameMs;
      fireDueTimeouts();
      const batch = [...frames];
      frames.clear();
      for (const [, cb] of batch) cb(now);
    },
    advance(ms) {
      const end = now + ms;
      while (now < end) driver.advanceFrame();
    },
    hasPendingWork: () => frames.size > 0 || timeouts.size > 0,
    runUntilIdle({ maxFrames }) {
      let count = 0;
      while (driver.hasPendingWork() && count < maxFrames) {
        driver.advanceFrame();
        count++;
      }
      return { idle: !driver.hasPendingWork(), frames: count };
    },
  };
  return driver;
}

let frameDriver: AnimationFrameDriver = createSystemFrameDriver();
let frameBatcher: (run: () => void) => void = (run) => run();

/** Replaces the clock and frame scheduler every Animated animation uses. Returns the previous one. */
export function setAnimationFrameDriver(driver: AnimationFrameDriver | null): AnimationFrameDriver {
  const previous = frameDriver;
  frameDriver = driver ?? createSystemFrameDriver();
  return previous;
}

export function getAnimationFrameDriver(): AnimationFrameDriver {
  return frameDriver;
}

/**
 * Wraps each frame / delay callback, so the host renderer can commit the component updates one frame
 * produces together (the OpenPeach reconciler installs its `flushSync`).
 */
export function setAnimationFrameBatcher(batcher: (run: () => void) => void): void {
  frameBatcher = batcher;
}

const requestFrame = (cb: () => void) =>
  frameDriver.requestAnimationFrame(() => frameBatcher(cb));
const cancelFrame = (handle: unknown) => {
  if (typeof handle === 'number') frameDriver.cancelAnimationFrame(handle);
};
const scheduleTimeout = (cb: () => void, ms: number) =>
  frameDriver.setTimeout(() => frameBatcher(cb), ms);
const cancelTimeout = (handle: unknown) => {
  if (typeof handle === 'number') frameDriver.clearTimeout(handle);
};

// ============================================================================
// InteractionManager handles (Animation.__isInteraction)
// ============================================================================

type InteractionHooks = {
  createInteractionHandle(): number;
  clearInteractionHandle(handle: number): void;
};
let interactionHooks: InteractionHooks | null = null;

/** Lets InteractionManager count running interaction animations, as RN's AnimatedValue.animate does. */
export function setAnimatedInteractionHooks(hooks: InteractionHooks): void {
  interactionHooks = hooks;
}

// ============================================================================
// Easing (Libraries/Animated/Easing.js, bezier.js)
// ============================================================================

function bezier(mX1: number, mY1: number, mX2: number, mY2: number): (x: number) => number {
  if (!(mX1 >= 0 && mX1 <= 1 && mX2 >= 0 && mX2 <= 1)) {
    throw new Error('bezier x values must be in [0, 1] range');
  }
  const NEWTON_ITERATIONS = 4;
  const NEWTON_MIN_SLOPE = 0.001;
  const SUBDIVISION_PRECISION = 0.0000001;
  const SUBDIVISION_MAX_ITERATIONS = 10;
  const kSplineTableSize = 11;
  const kSampleStepSize = 1.0 / (kSplineTableSize - 1.0);
  const A = (a1: number, a2: number) => 1.0 - 3.0 * a2 + 3.0 * a1;
  const B = (a1: number, a2: number) => 3.0 * a2 - 6.0 * a1;
  const C = (a1: number) => 3.0 * a1;
  const calcBezier = (t: number, a1: number, a2: number) =>
    ((A(a1, a2) * t + B(a1, a2)) * t + C(a1)) * t;
  const getSlope = (t: number, a1: number, a2: number) =>
    3.0 * A(a1, a2) * t * t + 2.0 * B(a1, a2) * t + C(a1);
  const sampleValues = new Float32Array(kSplineTableSize);
  if (mX1 !== mY1 || mX2 !== mY2) {
    for (let i = 0; i < kSplineTableSize; ++i) sampleValues[i] = calcBezier(i * kSampleStepSize, mX1, mX2);
  }
  const getTForX = (aX: number) => {
    let intervalStart = 0.0;
    let currentSample = 1;
    const lastSample = kSplineTableSize - 1;
    for (; currentSample !== lastSample && sampleValues[currentSample]! <= aX; ++currentSample) {
      intervalStart += kSampleStepSize;
    }
    --currentSample;
    const dist =
      (aX - sampleValues[currentSample]!) /
      (sampleValues[currentSample + 1]! - sampleValues[currentSample]!);
    const guessForT = intervalStart + dist * kSampleStepSize;
    const initialSlope = getSlope(guessForT, mX1, mX2);
    if (initialSlope >= NEWTON_MIN_SLOPE) {
      let t = guessForT;
      for (let i = 0; i < NEWTON_ITERATIONS; ++i) {
        const slope = getSlope(t, mX1, mX2);
        if (slope === 0.0) return t;
        t -= (calcBezier(t, mX1, mX2) - aX) / slope;
      }
      return t;
    }
    if (initialSlope === 0.0) return guessForT;
    let a = intervalStart;
    let b = intervalStart + kSampleStepSize;
    let currentX: number;
    let currentT: number;
    let i = 0;
    do {
      currentT = a + (b - a) / 2.0;
      currentX = calcBezier(currentT, mX1, mX2) - aX;
      if (currentX > 0.0) b = currentT;
      else a = currentT;
    } while (Math.abs(currentX) > SUBDIVISION_PRECISION && ++i < SUBDIVISION_MAX_ITERATIONS);
    return currentT;
  };
  return (x: number) => {
    if (mX1 === mY1 && mX2 === mY2) return x;
    if (x === 0) return 0;
    if (x === 1) return 1;
    return calcBezier(getTForX(x), mY1, mY2);
  };
}

type EasingFunction = (t: number) => number;
let easeCurve: EasingFunction | undefined;

export const Easing = {
  step0: (n: number) => (n > 0 ? 1 : 0),
  step1: (n: number) => (n >= 1 ? 1 : 0),
  linear: (t: number) => t,
  ease(t: number): number {
    easeCurve ??= bezier(0.42, 0, 1, 1);
    return easeCurve(t);
  },
  quad: (t: number) => t * t,
  cubic: (t: number) => t * t * t,
  poly: (n: number): EasingFunction => (t) => Math.pow(t, n),
  sin: (t: number) => 1 - Math.cos((t * Math.PI) / 2),
  circle: (t: number) => 1 - Math.sqrt(1 - t * t),
  exp: (t: number) => Math.pow(2, 10 * (t - 1)),
  elastic(bounciness = 1): EasingFunction {
    const p = bounciness * Math.PI;
    return (t) => 1 - Math.pow(Math.cos((t * Math.PI) / 2), 3) * Math.cos(t * p);
  },
  back(s = 1.70158): EasingFunction {
    return (t) => t * t * ((s + 1) * t - s);
  },
  bounce(t: number): number {
    if (t < 1 / 2.75) return 7.5625 * t * t;
    if (t < 2 / 2.75) {
      const t2 = t - 1.5 / 2.75;
      return 7.5625 * t2 * t2 + 0.75;
    }
    if (t < 2.5 / 2.75) {
      const t2 = t - 2.25 / 2.75;
      return 7.5625 * t2 * t2 + 0.9375;
    }
    const t2 = t - 2.625 / 2.75;
    return 7.5625 * t2 * t2 + 0.984375;
  },
  bezier,
  in: (easing: EasingFunction): EasingFunction => easing,
  out: (easing: EasingFunction): EasingFunction => (t) => 1 - easing(1 - t),
  inOut: (easing: EasingFunction): EasingFunction => (t) =>
    t < 0.5 ? easing(t * 2) / 2 : 1 - easing((1 - t) * 2) / 2,
};

// ============================================================================
// Nodes (nodes/AnimatedNode, AnimatedWithChildren, ...)
// ============================================================================

export type ValueListenerCallback = (state: { value: any }) => unknown;
let uniqueListenerId = 1;

export class AnimatedNode {
  _listeners: Record<string, ValueListenerCallback> = {};
  __attach(): void {}
  __detach(): void {}
  __getValue(): any {
    return undefined;
  }
  __getAnimatedValue(): any {
    return this.__getValue();
  }
  __addChild(_child: AnimatedNode): void {}
  __removeChild(_child: AnimatedNode): void {}
  __getChildren(): AnimatedNode[] {
    return [];
  }
  addListener(callback: ValueListenerCallback): string {
    const id = String(uniqueListenerId++);
    this._listeners[id] = callback;
    return id;
  }
  removeListener(id: string): void {
    delete this._listeners[id];
  }
  removeAllListeners(): void {
    this._listeners = {};
  }
  hasListeners(): boolean {
    return Object.keys(this._listeners).length > 0;
  }
  __callListeners(value: any): void {
    for (const key in this._listeners) this._listeners[key]!({ value });
  }
  toJSON(): unknown {
    return this.__getValue();
  }
}

export class AnimatedWithChildren extends AnimatedNode {
  _children: AnimatedNode[] = [];
  __addChild(child: AnimatedNode): void {
    if (this._children.length === 0) this.__attach();
    this._children.push(child);
  }
  __removeChild(child: AnimatedNode): void {
    const index = this._children.indexOf(child);
    if (index === -1) return;
    this._children.splice(index, 1);
    if (this._children.length === 0) this.__detach();
  }
  __getChildren(): AnimatedNode[] {
    return this._children;
  }
  __callListeners(value: any): void {
    super.__callListeners(value);
    for (const child of this._children) {
      child.__callListeners(child.__getValue());
    }
  }
}

type ExtrapolateType = 'extend' | 'identity' | 'clamp';
export interface InterpolationConfigType<OutputT extends number | string = number | string> {
  inputRange: readonly number[];
  outputRange: readonly OutputT[];
  easing?: EasingFunction;
  extrapolate?: ExtrapolateType;
  extrapolateLeft?: ExtrapolateType;
  extrapolateRight?: ExtrapolateType;
}

function interpolateSegment(
  input: number,
  inputMin: number,
  inputMax: number,
  outputMin: number,
  outputMax: number,
  easing: EasingFunction,
  extrapolateLeft: ExtrapolateType,
  extrapolateRight: ExtrapolateType
): number {
  let result = input;
  if (result < inputMin) {
    if (extrapolateLeft === 'identity') return result;
    if (extrapolateLeft === 'clamp') result = inputMin;
  }
  if (result > inputMax) {
    if (extrapolateRight === 'identity') return result;
    if (extrapolateRight === 'clamp') result = inputMax;
  }
  if (outputMin === outputMax) return outputMin;
  if (inputMin === inputMax) return input <= inputMin ? outputMin : outputMax;
  if (inputMin === -Infinity) result = -result;
  else if (inputMax === Infinity) result = result - inputMin;
  else result = (result - inputMin) / (inputMax - inputMin);
  result = easing(result);
  if (outputMin === -Infinity) result = -result;
  else if (outputMax === Infinity) result = result + outputMin;
  else result = result * (outputMax - outputMin) + outputMin;
  return result;
}

function findRange(input: number, inputRange: readonly number[]): number {
  let i;
  for (i = 1; i < inputRange.length - 1; ++i) {
    if (inputRange[i]! >= input) break;
  }
  return i - 1;
}

// RN's normalizeColor accepts every CSS colour; strings it cannot parse pass through unchanged.
function colorToRgba(input: string): string {
  const parsed = parseColorRGBA(input, [Number.NaN, 0, 0, 0]);
  if (Number.isNaN(parsed[0])) return input;
  const [r, g, b, a] = parsed;
  return `rgba(${Math.round(r * 255)}, ${Math.round(g * 255)}, ${Math.round(b * 255)}, ${a})`;
}

const stringShapeRegex = /[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/g;

function createInterpolation(config: InterpolationConfigType): (input: number) => number | string {
  if (config.outputRange && typeof config.outputRange[0] === 'string') {
    return createInterpolationFromStringOutputRange(config as InterpolationConfigType<string>);
  }
  const outputRange = config.outputRange as readonly number[];
  const inputRange = config.inputRange;
  if (inputRange.length !== outputRange.length) {
    throw new Error(
      `inputRange (${inputRange.length}) and outputRange (${outputRange.length}) must have the same length`
    );
  }
  for (let i = 1; i < inputRange.length; ++i) {
    if (!(inputRange[i]! >= inputRange[i - 1]!)) {
      throw new Error('inputRange must be monotonically non-decreasing ' + String(inputRange));
    }
  }
  const easing = config.easing || Easing.linear;
  const extrapolateLeft = config.extrapolateLeft ?? config.extrapolate ?? 'extend';
  const extrapolateRight = config.extrapolateRight ?? config.extrapolate ?? 'extend';
  return (input) => {
    if (typeof input !== 'number') throw new Error('Cannot interpolation an input which is not a number');
    const range = findRange(input, inputRange);
    return interpolateSegment(
      input,
      inputRange[range]!,
      inputRange[range + 1]!,
      outputRange[range]!,
      outputRange[range + 1]!,
      easing,
      extrapolateLeft,
      extrapolateRight
    );
  };
}

function createInterpolationFromStringOutputRange(
  config: InterpolationConfigType<string>
): (input: number) => string {
  const outputRange = config.outputRange.map(colorToRgba);
  const pattern = outputRange[0]!.replace(stringShapeRegex, '');
  for (let i = 1; i < outputRange.length; ++i) {
    if (pattern !== outputRange[i]!.replace(stringShapeRegex, '')) {
      throw new Error('invalid pattern ' + outputRange[0] + ' and ' + outputRange[i]);
    }
  }
  const shape = outputRange[0]!.match(stringShapeRegex) ?? [];
  const outputRanges: number[][] = shape.map(() => []);
  for (const value of outputRange) {
    (value.match(stringShapeRegex) ?? []).forEach((n, i) => outputRanges[i]!.push(+n));
  }
  const interpolations = shape.map((_, i) =>
    createInterpolation({ ...config, outputRange: outputRanges[i]! })
  );
  const shouldRound = outputRange[0]!.startsWith('rgb');
  return (input) => {
    let i = 0;
    return outputRange[0]!.replace(stringShapeRegex, () => {
      let val = +interpolations[i++]!(input);
      if (shouldRound) val = i < 4 ? Math.round(val) : Math.round(val * 1000) / 1000;
      return String(val);
    });
  };
}

export class AnimatedInterpolation extends AnimatedWithChildren {
  _parent: AnimatedNode;
  _config: InterpolationConfigType;
  _interpolation: (input: number) => number | string;
  constructor(parent: AnimatedNode, config: InterpolationConfigType) {
    super();
    this._parent = parent;
    this._config = config;
    this._interpolation = createInterpolation(config);
  }
  __getValue(): number | string {
    const parentValue = this._parent.__getValue();
    if (typeof parentValue !== 'number') throw new Error('Cannot interpolate an input which is not a number.');
    return this._interpolation(parentValue);
  }
  interpolate(config: InterpolationConfigType): AnimatedInterpolation {
    return new AnimatedInterpolation(this, config);
  }
  __attach(): void {
    this._parent.__addChild(this);
  }
  __detach(): void {
    this._parent.__removeChild(this);
  }
}

/** Shared base of the arithmetic nodes: interpolate() and attach/detach to their operands. */
abstract class AnimatedOperator extends AnimatedWithChildren {
  protected abstract operands(): AnimatedNode[];
  interpolate(config: InterpolationConfigType): AnimatedInterpolation {
    return new AnimatedInterpolation(this, config);
  }
  __attach(): void {
    for (const node of this.operands()) node.__addChild(this);
  }
  __detach(): void {
    for (const node of this.operands()) node.__removeChild(this);
  }
}

type NumericOperand = AnimatedNode | number;
const toNode = (v: NumericOperand): AnimatedNode => (typeof v === 'number' ? new AnimatedValue(v) : v);

export class AnimatedAddition extends AnimatedOperator {
  _a: AnimatedNode;
  _b: AnimatedNode;
  constructor(a: NumericOperand, b: NumericOperand) {
    super();
    this._a = toNode(a);
    this._b = toNode(b);
  }
  protected operands() {
    return [this._a, this._b];
  }
  __getValue(): number {
    return this._a.__getValue() + this._b.__getValue();
  }
}

export class AnimatedSubtraction extends AnimatedOperator {
  _a: AnimatedNode;
  _b: AnimatedNode;
  constructor(a: NumericOperand, b: NumericOperand) {
    super();
    this._a = toNode(a);
    this._b = toNode(b);
  }
  protected operands() {
    return [this._a, this._b];
  }
  __getValue(): number {
    return this._a.__getValue() - this._b.__getValue();
  }
}

export class AnimatedMultiplication extends AnimatedOperator {
  _a: AnimatedNode;
  _b: AnimatedNode;
  constructor(a: NumericOperand, b: NumericOperand) {
    super();
    this._a = toNode(a);
    this._b = toNode(b);
  }
  protected operands() {
    return [this._a, this._b];
  }
  __getValue(): number {
    return this._a.__getValue() * this._b.__getValue();
  }
}

export class AnimatedDivision extends AnimatedOperator {
  _a: AnimatedNode;
  _b: AnimatedNode;
  _warnedAboutDivideByZero = false;
  constructor(a: NumericOperand, b: NumericOperand) {
    super();
    if (b === 0 || (b instanceof AnimatedNode && b.__getValue() === 0)) {
      console.error('Detected potential division by zero in AnimatedDivision');
    }
    this._a = toNode(a);
    this._b = toNode(b);
  }
  protected operands() {
    return [this._a, this._b];
  }
  __getValue(): number {
    const a = this._a.__getValue();
    const b = this._b.__getValue();
    if (b === 0) {
      if (!this._warnedAboutDivideByZero) {
        console.error('Detected division by zero in AnimatedDivision');
        this._warnedAboutDivideByZero = true;
      }
      return 0;
    }
    this._warnedAboutDivideByZero = false;
    return a / b;
  }
}

export class AnimatedModulo extends AnimatedOperator {
  _a: AnimatedNode;
  _modulus: number;
  constructor(a: AnimatedNode, modulus: number) {
    super();
    this._a = a;
    this._modulus = modulus;
  }
  protected operands() {
    return [this._a];
  }
  __getValue(): number {
    return ((this._a.__getValue() % this._modulus) + this._modulus) % this._modulus;
  }
}

export class AnimatedDiffClamp extends AnimatedOperator {
  _a: AnimatedNode;
  _min: number;
  _max: number;
  _value: number;
  _lastValue: number;
  constructor(a: AnimatedNode, min: number, max: number) {
    super();
    this._a = a;
    this._min = min;
    this._max = max;
    this._value = this._lastValue = this._a.__getValue();
  }
  protected operands() {
    return [this._a];
  }
  __getValue(): number {
    const value = this._a.__getValue();
    const diff = value - this._lastValue;
    this._lastValue = value;
    this._value = Math.min(Math.max(this._value + diff, this._min), this._max);
    return this._value;
  }
}

/** Finds the AnimatedProps nodes below a value and re-renders them (AnimatedValue._flush). */
function flushAnimatedProps(rootNode: AnimatedNode): void {
  const animatedProps = new Set<AnimatedProps>();
  const find = (node: AnimatedNode) => {
    if (node instanceof AnimatedProps) animatedProps.add(node);
    else node.__getChildren().forEach(find);
  };
  find(rootNode);
  animatedProps.forEach((p) => p.update());
}

export class AnimatedValue extends AnimatedWithChildren {
  _value: number;
  _startingValue: number;
  _offset = 0;
  _animation: Animation | null = null;
  _tracking: AnimatedTracking | null = null;
  constructor(value: number) {
    super();
    if (typeof value !== 'number') throw new Error('AnimatedValue: Attempting to set value to undefined');
    this._startingValue = this._value = value;
  }
  __detach(): void {
    this.stopAnimation();
  }
  __getValue(): number {
    return this._value + this._offset;
  }
  setValue(value: number): void {
    if (this._animation) {
      this._animation.stop();
      this._animation = null;
    }
    this._updateValue(value, true);
  }
  setOffset(offset: number): void {
    this._offset = offset;
  }
  flattenOffset(): void {
    this._value += this._offset;
    this._offset = 0;
  }
  extractOffset(): void {
    this._offset += this._value;
    this._value = 0;
  }
  stopAnimation(callback?: (value: number) => void): void {
    this.stopTracking();
    if (this._animation) this._animation.stop();
    this._animation = null;
    callback?.(this.__getValue());
  }
  resetAnimation(callback?: (value: number) => void): void {
    this.stopAnimation(callback);
    this._value = this._startingValue;
  }
  interpolate(config: InterpolationConfigType): AnimatedInterpolation {
    return new AnimatedInterpolation(this, config);
  }
  animate(animation: Animation, callback?: EndCallback | null): void {
    const handle = animation.__isInteraction ? interactionHooks?.createInteractionHandle() ?? null : null;
    const previousAnimation = this._animation;
    if (this._animation) this._animation.stop();
    this._animation = animation;
    animation.start(
      this._value,
      (value) => this._updateValue(value, true),
      (result) => {
        this._animation = null;
        if (handle !== null) interactionHooks?.clearInteractionHandle(handle);
        callback?.(result);
      },
      previousAnimation,
      this
    );
  }
  stopTracking(): void {
    this._tracking?.__detach();
    this._tracking = null;
  }
  track(tracking: AnimatedTracking): void {
    this.stopTracking();
    this._tracking = tracking;
    this._tracking.update();
  }
  _updateValue(value: number, flush: boolean): void {
    if (value === undefined) throw new Error('AnimatedValue: Attempting to set value to undefined');
    this._value = value;
    if (flush) flushAnimatedProps(this);
    super.__callListeners(this.__getValue());
  }
}

export class AnimatedValueXY extends AnimatedWithChildren {
  x: AnimatedValue;
  y: AnimatedValue;
  _listeners: Record<string, ValueListenerCallback> = {};
  private _xyListeners: Record<string, { x: string; y: string }> = {};
  constructor(valueIn?: { x: number | AnimatedValue; y: number | AnimatedValue }) {
    super();
    const value = valueIn ?? { x: 0, y: 0 };
    if (typeof value.x === 'number' && typeof value.y === 'number') {
      this.x = new AnimatedValue(value.x);
      this.y = new AnimatedValue(value.y);
    } else if (value.x instanceof AnimatedValue && value.y instanceof AnimatedValue) {
      this.x = value.x;
      this.y = value.y;
    } else {
      throw new Error('AnimatedValueXY must be initialized with an object of numbers or AnimatedValues.');
    }
  }
  setValue(value: { x: number; y: number }): void {
    this.x.setValue(value.x);
    this.y.setValue(value.y);
  }
  setOffset(offset: { x: number; y: number }): void {
    this.x.setOffset(offset.x);
    this.y.setOffset(offset.y);
  }
  flattenOffset(): void {
    this.x.flattenOffset();
    this.y.flattenOffset();
  }
  extractOffset(): void {
    this.x.extractOffset();
    this.y.extractOffset();
  }
  __getValue(): { x: number; y: number } {
    return { x: this.x.__getValue(), y: this.y.__getValue() };
  }
  resetAnimation(callback?: (value: { x: number; y: number }) => void): void {
    this.x.resetAnimation();
    this.y.resetAnimation();
    callback?.(this.__getValue());
  }
  stopAnimation(callback?: (value: { x: number; y: number }) => void): void {
    this.x.stopAnimation();
    this.y.stopAnimation();
    callback?.(this.__getValue());
  }
  addListener(callback: ValueListenerCallback): string {
    const id = String(uniqueListenerId++);
    const jointCallback = () => callback(this.__getValue() as unknown as { value: any });
    this._xyListeners[id] = { x: this.x.addListener(jointCallback), y: this.y.addListener(jointCallback) };
    return id;
  }
  removeListener(id: string): void {
    const pair = this._xyListeners[id];
    if (!pair) return;
    this.x.removeListener(pair.x);
    this.y.removeListener(pair.y);
    delete this._xyListeners[id];
  }
  removeAllListeners(): void {
    this.x.removeAllListeners();
    this.y.removeAllListeners();
    this._xyListeners = {};
  }
  getLayout(): { left: AnimatedValue; top: AnimatedValue } {
    return { left: this.x, top: this.y };
  }
  getTranslateTransform(): Array<{ translateX: AnimatedValue } | { translateY: AnimatedValue }> {
    return [{ translateX: this.x }, { translateY: this.y }];
  }
  __attach(): void {
    this.x.__addChild(this);
    this.y.__addChild(this);
  }
  __detach(): void {
    this.x.__removeChild(this);
    this.y.__removeChild(this);
  }
}

export class AnimatedTracking extends AnimatedNode {
  _value: AnimatedValue;
  _parent: AnimatedNode;
  _callback: EndCallback | null | undefined;
  _animationConfig: Record<string, any>;
  _animationClass: new (config: any) => Animation;
  constructor(
    value: AnimatedValue,
    parent: AnimatedNode,
    animationClass: new (config: any) => Animation,
    animationConfig: Record<string, any>,
    callback?: EndCallback | null
  ) {
    super();
    this._value = value;
    this._parent = parent;
    this._animationClass = animationClass;
    this._animationConfig = animationConfig;
    this._callback = callback;
    this.__attach();
  }
  __getValue(): unknown {
    return this._parent.__getValue();
  }
  __attach(): void {
    this._parent.__addChild(this);
  }
  __detach(): void {
    this._parent.__removeChild(this);
  }
  __callListeners(_value: any): void {
    this.update();
  }
  update(): void {
    this._value.animate(
      new this._animationClass({ ...this._animationConfig, toValue: this._animationConfig.toValue.__getValue() }),
      this._callback
    );
  }
}

// ============================================================================
// Props / style / transform nodes (nodes/AnimatedProps, AnimatedStyle, AnimatedTransform)
// ============================================================================

function flattenStyle(style: unknown): Record<string, unknown> {
  if (!style) return {};
  if (!Array.isArray(style)) return { ...(style as Record<string, unknown>) };
  const out: Record<string, unknown> = {};
  for (const item of style) Object.assign(out, flattenStyle(item));
  return out;
}

class AnimatedTransform extends AnimatedWithChildren {
  _transforms: ReadonlyArray<Record<string, unknown>>;
  constructor(transforms: ReadonlyArray<Record<string, unknown>>) {
    super();
    this._transforms = transforms;
  }
  private nodes(): AnimatedNode[] {
    const out: AnimatedNode[] = [];
    for (const t of this._transforms) for (const k in t) if (t[k] instanceof AnimatedNode) out.push(t[k] as AnimatedNode);
    return out;
  }
  __getValue(): Array<Record<string, unknown>> {
    return this._transforms.map((t) => {
      const result: Record<string, unknown> = {};
      for (const k in t) {
        const v = t[k];
        result[k] = v instanceof AnimatedNode ? v.__getValue() : v;
      }
      return result;
    });
  }
  __attach(): void {
    for (const n of this.nodes()) n.__addChild(this);
  }
  __detach(): void {
    for (const n of this.nodes()) n.__removeChild(this);
  }
}

class AnimatedStyle extends AnimatedWithChildren {
  _style: Record<string, unknown>;
  constructor(style: unknown) {
    super();
    let flat = flattenStyle(style);
    if (Array.isArray(flat.transform)) flat = { ...flat, transform: new AnimatedTransform(flat.transform) };
    this._style = flat;
  }
  __getValue(): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const k in this._style) {
      const v = this._style[k];
      out[k] = v instanceof AnimatedNode ? v.__getValue() : v;
    }
    return out;
  }
  __attach(): void {
    for (const k in this._style) {
      const v = this._style[k];
      if (v instanceof AnimatedNode) v.__addChild(this);
    }
  }
  __detach(): void {
    for (const k in this._style) {
      const v = this._style[k];
      if (v instanceof AnimatedNode) v.__removeChild(this);
    }
  }
}

function styleHasAnimatedNode(style: unknown): boolean {
  if (!style) return false;
  if (Array.isArray(style)) return style.some(styleHasAnimatedNode);
  if (typeof style !== 'object') return false;
  for (const v of Object.values(style as Record<string, unknown>)) {
    if (v instanceof AnimatedNode) return true;
    if (Array.isArray(v) && v.some((t) => t && typeof t === 'object' && Object.values(t).some((x) => x instanceof AnimatedNode))) {
      return true;
    }
  }
  return false;
}

export class AnimatedProps extends AnimatedNode {
  _props: Record<string, unknown>;
  _callback: () => void;
  constructor(props: Record<string, unknown>, callback: () => void) {
    super();
    // AnimatedProps wraps `style` in an AnimatedStyle when it carries animated values.
    this._props = styleHasAnimatedNode(props.style) ? { ...props, style: new AnimatedStyle(props.style) } : props;
    this._callback = callback;
  }
  __getValue(): Record<string, unknown> {
    const props: Record<string, unknown> = {};
    for (const key in this._props) {
      const value = this._props[key];
      if (value instanceof AnimatedNode) props[key] = value.__getValue();
      else if (value instanceof AnimatedEvent) props[key] = value.__getHandler();
      else props[key] = value;
    }
    return props;
  }
  __attach(): void {
    for (const key in this._props) {
      const value = this._props[key];
      if (value instanceof AnimatedNode) value.__addChild(this);
    }
  }
  __detach(): void {
    for (const key in this._props) {
      const value = this._props[key];
      if (value instanceof AnimatedNode) value.__removeChild(this);
    }
  }
  update(): void {
    this._callback();
  }
}

/** Resolves a props object the way AnimatedProps.__getValue does, for one-off (non-React) builds. */
export function resolveAnimatedProps<P extends Record<string, unknown>>(props: P): P {
  return new AnimatedProps(props, () => {}).__getValue() as P;
}

// ============================================================================
// Animations (animations/Animation, TimingAnimation, SpringAnimation, DecayAnimation)
// ============================================================================

export type EndResult = { finished: boolean };
export type EndCallback = (result: EndResult) => void;

export abstract class Animation {
  __active = false;
  __isInteraction = true;
  __iterations = 1;
  __onEnd: EndCallback | null | undefined = null;
  abstract start(
    fromValue: number,
    onUpdate: (value: number) => void,
    onEnd: EndCallback | null | undefined,
    previousAnimation: Animation | null,
    animatedValue: AnimatedValue
  ): void;
  stop(): void {}
  __debouncedOnEnd(result: EndResult): void {
    const onEnd = this.__onEnd;
    this.__onEnd = null;
    onEnd?.(result);
  }
}

interface AnimationConfig {
  isInteraction?: boolean;
  useNativeDriver?: boolean;
  onComplete?: EndCallback;
  iterations?: number;
}

export interface TimingAnimationConfig extends AnimationConfig {
  toValue: number | AnimatedNode | { x: number; y: number };
  easing?: EasingFunction;
  duration?: number;
  delay?: number;
}

let easeInOutCurve: EasingFunction | undefined;
const easeInOut = () => (easeInOutCurve ??= Easing.inOut(Easing.ease));

class TimingAnimation extends Animation {
  _startTime = 0;
  _fromValue = 0;
  _toValue: number;
  _duration: number;
  _delay: number;
  _easing: EasingFunction;
  _onUpdate: (value: number) => void = () => {};
  _animationFrame: unknown;
  _timeout: unknown;
  constructor(config: TimingAnimationConfig & { toValue: number }) {
    super();
    this._toValue = config.toValue;
    this._easing = config.easing ?? easeInOut();
    this._duration = config.duration ?? 500;
    this._delay = config.delay ?? 0;
    this.__iterations = config.iterations ?? 1;
    this.__isInteraction = config.isInteraction ?? !config.useNativeDriver;
  }
  start(fromValue: number, onUpdate: (v: number) => void, onEnd: EndCallback | null | undefined): void {
    this.__active = true;
    this._fromValue = fromValue;
    this._onUpdate = onUpdate;
    this.__onEnd = onEnd;
    const start = () => {
      if (this._duration === 0) {
        this._onUpdate(this._toValue);
        this.__debouncedOnEnd({ finished: true });
      } else {
        this._startTime = frameDriver.now();
        this._animationFrame = requestFrame(() => this.onUpdate());
      }
    };
    if (this._delay) this._timeout = scheduleTimeout(start, this._delay);
    else start();
  }
  onUpdate(): void {
    const now = frameDriver.now();
    if (now >= this._startTime + this._duration) {
      this._onUpdate(
        this._duration === 0 ? this._toValue : this._fromValue + this._easing(1) * (this._toValue - this._fromValue)
      );
      this.__debouncedOnEnd({ finished: true });
      return;
    }
    this._onUpdate(
      this._fromValue + this._easing((now - this._startTime) / this._duration) * (this._toValue - this._fromValue)
    );
    if (this.__active) this._animationFrame = requestFrame(() => this.onUpdate());
  }
  stop(): void {
    this.__active = false;
    cancelTimeout(this._timeout);
    cancelFrame(this._animationFrame);
    this.__debouncedOnEnd({ finished: false });
  }
}

export interface SpringAnimationConfig extends AnimationConfig {
  toValue: number | AnimatedNode | { x: number; y: number };
  overshootClamping?: boolean;
  restDisplacementThreshold?: number;
  restSpeedThreshold?: number;
  velocity?: number | { x: number; y: number };
  bounciness?: number;
  speed?: number;
  tension?: number;
  friction?: number;
  stiffness?: number;
  damping?: number;
  mass?: number;
  delay?: number;
}

// SpringConfig.js
const stiffnessFromOrigamiValue = (o: number) => (o - 30) * 3.62 + 194;
const dampingFromOrigamiValue = (o: number) => (o - 8) * 3 + 25;
function fromOrigamiTensionAndFriction(tension: number, friction: number) {
  return { stiffness: stiffnessFromOrigamiValue(tension), damping: dampingFromOrigamiValue(friction) };
}
function fromBouncinessAndSpeed(bounciness: number, speed: number) {
  const normalize = (value: number, start: number, end: number) => (value - start) / (end - start);
  const projectNormal = (n: number, start: number, end: number) => start + n * (end - start);
  const linearInterpolation = (t: number, start: number, end: number) => t * end + (1 - t) * start;
  const quadraticOutInterpolation = (t: number, start: number, end: number) =>
    linearInterpolation(2 * t - t * t, start, end);
  const b3Friction1 = (x: number) => 0.0007 * Math.pow(x, 3) - 0.031 * Math.pow(x, 2) + 0.64 * x + 1.28;
  const b3Friction2 = (x: number) => 0.000044 * Math.pow(x, 3) - 0.006 * Math.pow(x, 2) + 0.36 * x + 2;
  const b3Friction3 = (x: number) =>
    0.00000045 * Math.pow(x, 3) - 0.000332 * Math.pow(x, 2) + 0.1078 * x + 5.84;
  const b3Nobounce = (tension: number) =>
    tension <= 18 ? b3Friction1(tension) : tension <= 44 ? b3Friction2(tension) : b3Friction3(tension);
  let b = normalize(bounciness / 1.7, 0, 20);
  b = projectNormal(b, 0, 0.8);
  const s = normalize(speed / 1.7, 0, 20);
  const bouncyTension = projectNormal(s, 0.5, 200);
  const bouncyFriction = quadraticOutInterpolation(b, b3Nobounce(bouncyTension), 0.01);
  return { stiffness: stiffnessFromOrigamiValue(bouncyTension), damping: dampingFromOrigamiValue(bouncyFriction) };
}

class SpringAnimation extends Animation {
  _overshootClamping: boolean;
  _restDisplacementThreshold: number;
  _restSpeedThreshold: number;
  _lastVelocity: number;
  _startPosition = 0;
  _lastPosition = 0;
  _fromValue = 0;
  _toValue: number;
  _stiffness: number;
  _damping: number;
  _mass: number;
  _initialVelocity: number;
  _delay: number;
  _timeout: unknown;
  _lastTime = 0;
  _frameTime = 0;
  _onUpdate: (value: number) => void = () => {};
  _animationFrame: unknown;
  constructor(config: SpringAnimationConfig & { toValue: number; velocity?: number }) {
    super();
    this._overshootClamping = config.overshootClamping ?? false;
    this._restDisplacementThreshold = config.restDisplacementThreshold ?? 0.001;
    this._restSpeedThreshold = config.restSpeedThreshold ?? 0.001;
    this._initialVelocity = config.velocity ?? 0;
    this._lastVelocity = config.velocity ?? 0;
    this._toValue = config.toValue;
    this._delay = config.delay ?? 0;
    this.__isInteraction = config.isInteraction ?? !config.useNativeDriver;
    this.__iterations = config.iterations ?? 1;
    const hasSdm = config.stiffness !== undefined || config.damping !== undefined || config.mass !== undefined;
    const hasBs = config.bounciness !== undefined || config.speed !== undefined;
    const hasTf = config.tension !== undefined || config.friction !== undefined;
    if (Number(hasSdm) + Number(hasBs) + Number(hasTf) > 1) {
      throw new Error(
        'You can define one of bounciness/speed, tension/friction, or stiffness/damping/mass, but not more than one'
      );
    }
    if (hasSdm) {
      this._stiffness = config.stiffness ?? 100;
      this._damping = config.damping ?? 10;
      this._mass = config.mass ?? 1;
    } else if (hasBs) {
      const c = fromBouncinessAndSpeed(config.bounciness ?? 8, config.speed ?? 12);
      this._stiffness = c.stiffness;
      this._damping = c.damping;
      this._mass = 1;
    } else {
      const c = fromOrigamiTensionAndFriction(config.tension ?? 40, config.friction ?? 7);
      this._stiffness = c.stiffness;
      this._damping = c.damping;
      this._mass = 1;
    }
    if (!(this._stiffness > 0)) throw new Error('Stiffness value must be greater than 0');
    if (!(this._damping > 0)) throw new Error('Damping value must be greater than 0');
    if (!(this._mass > 0)) throw new Error('Mass value must be greater than 0');
  }
  getInternalState() {
    return { lastPosition: this._lastPosition, lastVelocity: this._lastVelocity, lastTime: this._lastTime };
  }
  start(
    fromValue: number,
    onUpdate: (v: number) => void,
    onEnd: EndCallback | null | undefined,
    previousAnimation: Animation | null
  ): void {
    this.__active = true;
    this._startPosition = fromValue;
    this._lastPosition = this._startPosition;
    this._onUpdate = onUpdate;
    this.__onEnd = onEnd;
    this._lastTime = frameDriver.now();
    this._frameTime = 0.0;
    if (previousAnimation instanceof SpringAnimation) {
      const s = previousAnimation.getInternalState();
      this._lastPosition = s.lastPosition;
      this._lastVelocity = s.lastVelocity;
      this._initialVelocity = this._lastVelocity;
      this._lastTime = s.lastTime;
    }
    if (this._delay) this._timeout = scheduleTimeout(() => this.onUpdate(), this._delay);
    else this.onUpdate();
  }
  onUpdate(): void {
    const MAX_STEPS = 64;
    let now = frameDriver.now();
    if (now > this._lastTime + MAX_STEPS) now = this._lastTime + MAX_STEPS;
    const deltaTime = (now - this._lastTime) / 1000;
    this._frameTime += deltaTime;
    const c = this._damping;
    const m = this._mass;
    const k = this._stiffness;
    const v0 = -this._initialVelocity;
    const zeta = c / (2 * Math.sqrt(k * m));
    const omega0 = Math.sqrt(k / m);
    const omega1 = omega0 * Math.sqrt(1.0 - zeta * zeta);
    const x0 = this._toValue - this._startPosition;
    let position: number;
    let velocity: number;
    const t = this._frameTime;
    if (zeta < 1) {
      const envelope = Math.exp(-zeta * omega0 * t);
      position =
        this._toValue -
        envelope * (((v0 + zeta * omega0 * x0) / omega1) * Math.sin(omega1 * t) + x0 * Math.cos(omega1 * t));
      velocity =
        zeta * omega0 * envelope * ((Math.sin(omega1 * t) * (v0 + zeta * omega0 * x0)) / omega1 + x0 * Math.cos(omega1 * t)) -
        envelope * (Math.cos(omega1 * t) * (v0 + zeta * omega0 * x0) - omega1 * x0 * Math.sin(omega1 * t));
    } else {
      const envelope = Math.exp(-omega0 * t);
      position = this._toValue - envelope * (x0 + (v0 + omega0 * x0) * t);
      velocity = envelope * (v0 * (t * omega0 - 1) + t * x0 * (omega0 * omega0));
    }
    this._lastTime = now;
    this._lastPosition = position;
    this._lastVelocity = velocity;
    this._onUpdate(position);
    if (!this.__active) return;
    let isOvershooting = false;
    if (this._overshootClamping && this._stiffness !== 0) {
      isOvershooting = this._startPosition < this._toValue ? position > this._toValue : position < this._toValue;
    }
    const isVelocity = Math.abs(velocity) <= this._restSpeedThreshold;
    const isDisplacement =
      this._stiffness === 0 || Math.abs(this._toValue - position) <= this._restDisplacementThreshold;
    if (isOvershooting || (isVelocity && isDisplacement)) {
      if (this._stiffness !== 0) {
        this._lastPosition = this._toValue;
        this._lastVelocity = 0;
        this._onUpdate(this._toValue);
      }
      this.__debouncedOnEnd({ finished: true });
      return;
    }
    this._animationFrame = requestFrame(() => this.onUpdate());
  }
  stop(): void {
    this.__active = false;
    cancelTimeout(this._timeout);
    cancelFrame(this._animationFrame);
    this.__debouncedOnEnd({ finished: false });
  }
}

export interface DecayAnimationConfig extends AnimationConfig {
  velocity: number | { x: number; y: number };
  deceleration?: number;
}

class DecayAnimation extends Animation {
  _startTime = 0;
  _lastValue = 0;
  _fromValue = 0;
  _deceleration: number;
  _velocity: number;
  _onUpdate: (value: number) => void = () => {};
  _animationFrame: unknown;
  constructor(config: DecayAnimationConfig & { velocity: number }) {
    super();
    this._deceleration = config.deceleration ?? 0.998;
    this._velocity = config.velocity;
    this.__isInteraction = config.isInteraction ?? !config.useNativeDriver;
    this.__iterations = config.iterations ?? 1;
  }
  start(fromValue: number, onUpdate: (v: number) => void, onEnd: EndCallback | null | undefined): void {
    this.__active = true;
    this._lastValue = fromValue;
    this._fromValue = fromValue;
    this._onUpdate = onUpdate;
    this.__onEnd = onEnd;
    this._startTime = frameDriver.now();
    this._animationFrame = requestFrame(() => this.onUpdate());
  }
  onUpdate(): void {
    const now = frameDriver.now();
    const value =
      this._fromValue +
      (this._velocity / (1 - this._deceleration)) *
        (1 - Math.exp(-(1 - this._deceleration) * (now - this._startTime)));
    this._onUpdate(value);
    if (Math.abs(this._lastValue - value) < 0.1) {
      this.__debouncedOnEnd({ finished: true });
      return;
    }
    this._lastValue = value;
    if (this.__active) this._animationFrame = requestFrame(() => this.onUpdate());
  }
  stop(): void {
    this.__active = false;
    cancelFrame(this._animationFrame);
    this.__debouncedOnEnd({ finished: false });
  }
}

// ============================================================================
// Composition (AnimatedImplementation.js)
// ============================================================================

export interface CompositeAnimation {
  start(callback?: EndCallback | null): void;
  stop(): void;
  reset(): void;
  _startNativeLoop(iterations?: number): void;
  _isUsingNativeDriver(): boolean;
}

type AnimatableValue = AnimatedValue | AnimatedValueXY;

const combineCallbacks = (callback: EndCallback | null | undefined, config: AnimationConfig) => {
  if (callback && config.onComplete) {
    return (result: EndResult) => {
      config.onComplete?.(result);
      callback(result);
    };
  }
  return callback || config.onComplete;
};

function maybeVectorAnim<C extends Record<string, any>>(
  value: AnimatableValue,
  config: C,
  anim: (value: AnimatedValue, config: C) => CompositeAnimation
): CompositeAnimation | null {
  if (!(value instanceof AnimatedValueXY)) return null;
  const configX: Record<string, any> = { ...config };
  const configY: Record<string, any> = { ...config };
  for (const key in config) {
    const entry = config[key];
    if (entry && typeof entry === 'object' && entry.x !== undefined && entry.y !== undefined) {
      configX[key] = entry.x;
      configY[key] = entry.y;
    }
  }
  return parallel([anim(value.x, configX as C), anim(value.y, configY as C)], { stopTogether: false });
}

function singleAnimation<C extends AnimationConfig & { toValue?: unknown }>(
  value: AnimatableValue,
  config: C,
  AnimationClass: new (config: any) => Animation,
  self: (value: AnimatableValue, config: C) => CompositeAnimation,
  tracks: boolean
): CompositeAnimation {
  const start = (animatedValue: AnimatedValue, configuration: C, callback?: EndCallback | null) => {
    const cb = combineCallbacks(callback, configuration);
    animatedValue.stopTracking();
    if (tracks && configuration.toValue instanceof AnimatedNode) {
      animatedValue.track(new AnimatedTracking(animatedValue, configuration.toValue, AnimationClass, configuration, cb));
    } else {
      animatedValue.animate(new AnimationClass(configuration), cb);
    }
  };
  const vector = maybeVectorAnim(value, config, self);
  if (vector) return vector;
  const single = value as AnimatedValue;
  return {
    start: (callback) => start(single, config, callback),
    stop: () => single.stopAnimation(),
    reset: () => single.resetAnimation(),
    _startNativeLoop: (iterations) => start(single, { ...config, iterations }),
    _isUsingNativeDriver: () => config.useNativeDriver || false,
  };
}

export const timing = (value: AnimatableValue, config: TimingAnimationConfig): CompositeAnimation =>
  singleAnimation(value, config, TimingAnimation, timing, true);
export const spring = (value: AnimatableValue, config: SpringAnimationConfig): CompositeAnimation =>
  singleAnimation(value, config, SpringAnimation, spring, true);
export const decay = (value: AnimatableValue, config: DecayAnimationConfig): CompositeAnimation =>
  singleAnimation(value, config, DecayAnimation, decay, false);

export function sequence(animations: CompositeAnimation[]): CompositeAnimation {
  let current = 0;
  let finished = false;
  return {
    start(callback) {
      // Matches RN >=0.75/main sequenceImpl: a finished sequence started again, even without
      // reset(), runs from its first animation. RN 0.70-0.74 threw here (facebook/react-native#59916).
      if (finished) {
        current = 0;
        finished = false;
      }
      const onComplete = (result: EndResult) => {
        if (!result.finished) {
          callback?.(result);
          return;
        }
        if (current === animations.length - 1) {
          finished = true;
          callback?.(result);
          return;
        }
        current++;
        animations[current]!.start(onComplete);
      };
      if (animations.length === 0) callback?.({ finished: true });
      else animations[current]!.start(onComplete);
    },
    stop() {
      if (current < animations.length) animations[current]!.stop();
    },
    reset() {
      animations.forEach((animation, idx) => {
        if (idx <= current) animation.reset();
      });
      current = 0;
      finished = false;
    },
    _startNativeLoop() {
      throw new Error('Loops run using the native driver cannot contain Animated.sequence animations');
    },
    _isUsingNativeDriver: () => false,
  };
}

export function parallel(
  animations: Array<CompositeAnimation | null | undefined>,
  config?: { stopTogether?: boolean } | null
): CompositeAnimation {
  let doneCount = 0;
  let runId = 0;
  const hasEnded: Record<number, boolean> = {};
  const stopTogether = !(config && config.stopTogether === false);
  const result: CompositeAnimation = {
    start(callback) {
      const currentRun = ++runId;
      doneCount = 0;
      for (let i = 0; i < animations.length; i++) {
        hasEnded[i] = false;
      }
      if (animations.length === 0) {
        callback?.({ finished: true });
        return;
      }
      animations.forEach((animation, idx) => {
        const cb = (endResult: EndResult) => {
          if (currentRun !== runId || hasEnded[idx]) return;
          hasEnded[idx] = true;
          doneCount++;
          if (doneCount === animations.length) {
            doneCount = 0;
            callback?.(endResult);
            return;
          }
          if (!endResult.finished && stopTogether) result.stop();
        };
        if (!animation) cb({ finished: true });
        else animation.start(cb);
      });
    },
    stop() {
      animations.forEach((animation, idx) => {
        if (!hasEnded[idx]) animation?.stop();
        hasEnded[idx] = true;
      });
    },
    reset() {
      runId++;
      doneCount = 0;
      animations.forEach((animation, idx) => {
        animation?.reset();
        hasEnded[idx] = false;
      });
    },
    _startNativeLoop() {
      throw new Error('Loops run using the native driver cannot contain Animated.parallel animations');
    },
    _isUsingNativeDriver: () => false,
  };
  return result;
}

export const delay = (time: number): CompositeAnimation =>
  timing(new AnimatedValue(0), { toValue: 0, delay: time, duration: 0, useNativeDriver: false });

export const stagger = (time: number, animations: CompositeAnimation[]): CompositeAnimation =>
  parallel(animations.map((animation, i) => sequence([delay(time * i), animation])));

export function loop(
  animation: CompositeAnimation,
  { iterations = -1, resetBeforeIteration = true }: { iterations?: number; resetBeforeIteration?: boolean } = {}
): CompositeAnimation {
  let isFinished = false;
  let iterationsSoFar = 0;
  let runId = 0;
  return {
    start(callback) {
      const currentRun = ++runId;
      isFinished = false;
      iterationsSoFar = 0;
      const restart = (result: EndResult = { finished: true }) => {
        if (currentRun !== runId) return;
        if (isFinished || iterationsSoFar === iterations || result.finished === false) {
          callback?.(result);
        } else {
          iterationsSoFar++;
          if (resetBeforeIteration) animation.reset();
          animation.start(restart);
        }
      };
      if (!animation || iterations === 0) callback?.({ finished: true });
      else restart();
    },
    stop() {
      isFinished = true;
      animation.stop();
    },
    reset() {
      runId++;
      iterationsSoFar = 0;
      isFinished = false;
      animation.reset();
    },
    _startNativeLoop() {
      throw new Error('Loops run using the native driver cannot contain Animated.loop animations');
    },
    _isUsingNativeDriver: () => animation._isUsingNativeDriver(),
  };
}

// ============================================================================
// Events (AnimatedEvent.js)
// ============================================================================

type Mapping = { [key: string]: Mapping } | AnimatedValue | AnimatedValueXY;

export class AnimatedEvent {
  _argMapping: ReadonlyArray<Mapping | null | undefined>;
  _listeners: Array<(...args: any[]) => void> = [];
  __isNative: boolean;
  constructor(
    argMapping: ReadonlyArray<Mapping | null | undefined>,
    config?: { useNativeDriver?: boolean; listener?: (...args: any[]) => void } | null
  ) {
    this._argMapping = argMapping;
    const cfg = config ?? { useNativeDriver: false };
    if (cfg.listener) this.__addListener(cfg.listener);
    this.__isNative = cfg.useNativeDriver === true;
  }
  __addListener(callback: (...args: any[]) => void): void {
    this._listeners.push(callback);
  }
  __removeListener(callback: (...args: any[]) => void): void {
    this._listeners = this._listeners.filter((l) => l !== callback);
  }
  // Native-driven events update their values on the UI thread in RN; here both paths map in JS.
  __getHandler(): (...args: any[]) => void {
    return (...args: any[]) => {
      const traverse = (recMapping: Mapping | null | undefined, recEvt: any) => {
        if (recMapping instanceof AnimatedValue) {
          if (typeof recEvt === 'number') recMapping.setValue(recEvt);
        } else if (recMapping instanceof AnimatedValueXY) {
          if (recEvt && typeof recEvt === 'object') {
            traverse(recMapping.x, recEvt.x);
            traverse(recMapping.y, recEvt.y);
          }
        } else if (recMapping && typeof recMapping === 'object' && recEvt && typeof recEvt === 'object') {
          for (const key in recMapping) traverse((recMapping as Record<string, Mapping>)[key], recEvt[key]);
        }
      };
      this._argMapping.forEach((mapping, idx) => traverse(mapping, args[idx]));
      this._callListeners(...args);
    };
  }
  _callListeners = (...args: any[]) => {
    this._listeners.forEach((listener) => listener(...args));
  };
}

export function event(
  argMapping: ReadonlyArray<Mapping | null | undefined>,
  config?: { useNativeDriver?: boolean; listener?: (...args: any[]) => void } | null
): any {
  const animatedEvent = new AnimatedEvent(argMapping, config);
  return animatedEvent.__isNative ? animatedEvent : animatedEvent.__getHandler();
}

export function forkEvent(
  evt: AnimatedEvent | ((...args: any[]) => void) | null | undefined,
  listener: (...args: any[]) => void
): AnimatedEvent | ((...args: any[]) => void) {
  if (!evt) return listener;
  if (evt instanceof AnimatedEvent) {
    evt.__addListener(listener);
    return evt;
  }
  return (...args: any[]) => {
    evt(...args);
    listener(...args);
  };
}

export function unforkEvent(
  evt: AnimatedEvent | ((...args: any[]) => void) | null | undefined,
  listener: (...args: any[]) => void
): void {
  if (evt instanceof AnimatedEvent) evt.__removeListener(listener);
}

export function attachNativeEvent(
  _viewRef: unknown,
  _eventName: string,
  _argMapping: ReadonlyArray<Mapping | null | undefined>
): { detach: () => void } {
  return { detach() {} };
}

// ============================================================================
// createAnimatedComponent
// ============================================================================

/**
 * Wraps a component so animated values in its props (and style / transform) render as their
 * current values and re-render it when they change (RN's JS-driven `_animatedPropsCallback`, which
 * calls forceUpdate). React 19 passes `ref` as a prop, so it reaches `Component` unchanged.
 */
export function createAnimatedComponent<P extends object>(Component: React.ComponentType<P> | string) {
  function AnimatedComponent(props: P & Record<string, unknown>) {
    const [, forceUpdate] = React.useReducer((n: number) => n + 1, 0);
    const animatedProps = React.useMemo(() => new AnimatedProps(props, forceUpdate), [props]);
    // _attachProps: attach the new props before detaching the old ones. Detaching first would leave
    // a shared Animated.Value with no children, and AnimatedValue.__detach stops its animation.
    const attached = React.useRef<AnimatedProps | null>(null);
    React.useLayoutEffect(() => {
      const previous = attached.current;
      animatedProps.__attach();
      attached.current = animatedProps;
      if (previous && previous !== animatedProps) previous.__detach();
    }, [animatedProps]);
    React.useLayoutEffect(
      () => () => {
        attached.current?.__detach();
        attached.current = null;
      },
      []
    );
    const { passthroughAnimatedPropExplicitValues, ...value } = animatedProps.__getValue();
    const passthru = (passthroughAnimatedPropExplicitValues ?? {}) as Record<string, unknown>;
    const merged =
      passthru.style !== undefined
        ? { ...value, ...passthru, style: { ...flattenStyle(value.style), ...flattenStyle(passthru.style) } }
        : { ...value, ...passthru };
    return React.createElement(Component as React.ElementType, merged);
  }
  const name =
    typeof Component === 'string' ? Component : Component.displayName || Component.name || 'Component';
  AnimatedComponent.displayName = `Animated(${name})`;
  return AnimatedComponent;
}

export const add = (a: NumericOperand, b: NumericOperand) => new AnimatedAddition(a, b);
export const subtract = (a: NumericOperand, b: NumericOperand) => new AnimatedSubtraction(a, b);
export const divide = (a: NumericOperand, b: NumericOperand) => new AnimatedDivision(a, b);
export const multiply = (a: NumericOperand, b: NumericOperand) => new AnimatedMultiplication(a, b);
export const modulo = (a: AnimatedNode, modulus: number) => new AnimatedModulo(a, modulus);
export const diffClamp = (a: AnimatedNode, min: number, max: number) => new AnimatedDiffClamp(a, min, max);
