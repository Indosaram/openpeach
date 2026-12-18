/**
 * @openpeach/react-native — `react-native-gesture-handler` Multi-Touch Builders (`gesture-handler.ts`)
 *
 * Implements:
 *   - `GestureHandlerRootView`, `GestureDetector`
 *   - `Directions`, `State`
 *   - Fluent builders: `Gesture.Tap()`, `Gesture.Pan()`, `Gesture.Pinch()`,
 *     `Gesture.Rotation()`, `Gesture.LongPress()`, `Gesture.Fling()`
 *   - Combinators: `Gesture.Simultaneous`, `Gesture.Race`, `Gesture.Exclusive`
 *   - Multi-touch pointer tracking (2+ simultaneous pointers for Pinch/Rotation
 *     and velocity-threshold Fling) + `pointercancel` -> `onFinalize(event, false)`.
 */

import React, { cloneElement, isValidElement, useMemo, useRef, type ReactElement, type ReactNode } from 'react';
import { AnimatedEvent } from './animated-driver.ts';
import { MultiTouchGestureTracker, type SwipeDirection } from '../../../core/src/gestures.ts';

// ============================================================================
// Constants & Types
// ============================================================================

export const Directions = {
  RIGHT: 1,
  LEFT: 2,
  UP: 4,
  DOWN: 8,
} as const;

export const State = {
  UNDETERMINED: 0,
  FAILED: 1,
  BEGAN: 2,
  CANCELLED: 3,
  ACTIVE: 4,
  END: 5,
} as const;

export type GestureHandlerState = (typeof State)[keyof typeof State];

export interface GesturePointerInput {
  type:
    | 'pointerdown'
    | 'pointermove'
    | 'pointerup'
    | 'pointercancel'
    | 'pointerDown'
    | 'pointerMove'
    | 'pointerUp'
    | 'pointerCancel';
  pointerId?: number;
  x?: number;
  y?: number;
  timestampMs?: number;
}

export interface BaseGestureEvent {
  state: GestureHandlerState;
  numberOfPointers: number;
  x: number;
  y: number;
  absoluteX: number;
  absoluteY: number;
  timestampMs: number;
}

export interface TapEvent extends BaseGestureEvent {
  numberOfTaps: number;
}

export interface PanEvent extends BaseGestureEvent {
  translationX: number;
  translationY: number;
  changeX: number;
  changeY: number;
  velocityX: number;
  velocityY: number;
}

export interface PinchEvent extends BaseGestureEvent {
  scale: number;
  scaleChange: number;
  focalX: number;
  focalY: number;
  velocity: number;
}

export interface RotationEvent extends BaseGestureEvent {
  rotation: number;
  rotationChange: number;
  anchorX: number;
  anchorY: number;
  velocity: number;
}

export interface LongPressEvent extends BaseGestureEvent {
  duration: number;
}

export interface FlingEvent extends BaseGestureEvent {
  direction: SwipeDirection;
  velocityX: number;
  velocityY: number;
}

export type AnyGestureEvent =
  | TapEvent
  | PanEvent
  | PinchEvent
  | RotationEvent
  | LongPressEvent
  | FlingEvent;

export interface GestureCallbacks<E extends BaseGestureEvent = BaseGestureEvent> {
  onBegin?: (event: E) => void;
  onStart?: (event: E) => void;
  onUpdate?: (event: E) => void;
  onChange?: (event: E) => void;
  onEnd?: (event: E, success: boolean) => void;
  onFinalize?: (event: E, success: boolean) => void;
  onTouchesDown?: (event: E) => void;
  onTouchesMove?: (event: E) => void;
  onTouchesUp?: (event: E) => void;
  onTouchesCancelled?: (event: E) => void;
}

export type GestureKind =
  | 'tap'
  | 'pan'
  | 'pinch'
  | 'rotation'
  | 'longPress'
  | 'fling'
  | 'simultaneous'
  | 'race'
  | 'exclusive';

export interface GestureDescriptor {
  readonly __openpeachGesture: true;
  readonly kind: GestureKind;
  readonly config: Record<string, unknown>;
  readonly callbacks: GestureCallbacks<any>;
  readonly children?: GestureDescriptor[];
}

// ============================================================================
// Fluent Gesture Builders
// ============================================================================

abstract class BaseGestureBuilder<E extends BaseGestureEvent> implements GestureDescriptor {
  readonly __openpeachGesture = true as const;
  abstract readonly kind: GestureKind;
  readonly config: Record<string, unknown> = { enabled: true };
  readonly callbacks: GestureCallbacks<E> = {};

  enabled(value: boolean): this {
    this.config.enabled = Boolean(value);
    return this;
  }

  runOnJS(_value: boolean): this {
    return this;
  }

  onBegin(cb: (event: E) => void): this {
    this.callbacks.onBegin = cb;
    return this;
  }

  onStart(cb: (event: E) => void): this {
    this.callbacks.onStart = cb;
    return this;
  }

  onUpdate(cb: (event: E) => void): this {
    this.callbacks.onUpdate = cb;
    return this;
  }

  onChange(cb: (event: E) => void): this {
    this.callbacks.onChange = cb;
    return this;
  }

  onEnd(cb: (event: E, success: boolean) => void): this {
    this.callbacks.onEnd = cb;
    return this;
  }

  onFinalize(cb: (event: E, success: boolean) => void): this {
    this.callbacks.onFinalize = cb;
    return this;
  }

  onTouchesDown(cb: (event: E) => void): this {
    this.callbacks.onTouchesDown = cb;
    return this;
  }

  onTouchesMove(cb: (event: E) => void): this {
    this.callbacks.onTouchesMove = cb;
    return this;
  }

  onTouchesUp(cb: (event: E) => void): this {
    this.callbacks.onTouchesUp = cb;
    return this;
  }

  onTouchesCancelled(cb: (event: E) => void): this {
    this.callbacks.onTouchesCancelled = cb;
    return this;
  }
}

export class TapGestureBuilder extends BaseGestureBuilder<TapEvent> {
  readonly kind = 'tap' as const;
  constructor() {
    super();
    this.config.numberOfTaps = 1;
    this.config.maxDuration = 500;
    this.config.maxDistance = 10;
  }
  numberOfTaps(count: number): this {
    this.config.numberOfTaps = Math.max(1, Math.floor(count));
    return this;
  }
  maxDuration(ms: number): this {
    this.config.maxDuration = Math.max(0, ms);
    return this;
  }
  maxDistance(px: number): this {
    this.config.maxDistance = Math.max(0, px);
    return this;
  }
  maxDeltaX(px: number): this {
    this.config.maxDeltaX = Math.max(0, px);
    return this;
  }
  maxDeltaY(px: number): this {
    this.config.maxDeltaY = Math.max(0, px);
    return this;
  }
}

export class PanGestureBuilder extends BaseGestureBuilder<PanEvent> {
  readonly kind = 'pan' as const;
  constructor() {
    super();
    this.config.minDistance = 10;
    this.config.minPointers = 1;
    this.config.maxPointers = 10;
  }
  minDistance(px: number): this {
    this.config.minDistance = Math.max(0, px);
    return this;
  }
  minPointers(n: number): this {
    this.config.minPointers = Math.max(1, Math.floor(n));
    return this;
  }
  maxPointers(n: number): this {
    this.config.maxPointers = Math.max(1, Math.floor(n));
    return this;
  }
  activeOffsetX(offset: number | [number, number]): this {
    this.config.activeOffsetX = offset;
    return this;
  }
  activeOffsetY(offset: number | [number, number]): this {
    this.config.activeOffsetY = offset;
    return this;
  }
  failOffsetX(offset: number | [number, number]): this {
    this.config.failOffsetX = offset;
    return this;
  }
  failOffsetY(offset: number | [number, number]): this {
    this.config.failOffsetY = offset;
    return this;
  }
}

export class PinchGestureBuilder extends BaseGestureBuilder<PinchEvent> {
  readonly kind = 'pinch' as const;
}

export class RotationGestureBuilder extends BaseGestureBuilder<RotationEvent> {
  readonly kind = 'rotation' as const;
}

export class LongPressGestureBuilder extends BaseGestureBuilder<LongPressEvent> {
  readonly kind = 'longPress' as const;
  constructor() {
    super();
    this.config.minDuration = 500;
    this.config.maxDistance = 10;
  }
  minDuration(ms: number): this {
    this.config.minDuration = Math.max(0, ms);
    return this;
  }
  maxDistance(px: number): this {
    this.config.maxDistance = Math.max(0, px);
    return this;
  }
}

export class FlingGestureBuilder extends BaseGestureBuilder<FlingEvent> {
  readonly kind = 'fling' as const;
  constructor() {
    super();
    this.config.direction =
      Directions.RIGHT | Directions.LEFT | Directions.UP | Directions.DOWN;
    this.config.numberOfPointers = 1;
    this.config.minVelocity = 450;
    this.config.minDistance = 30;
  }
  direction(mask: number): this {
    this.config.direction = mask;
    return this;
  }
  numberOfPointers(count: number): this {
    this.config.numberOfPointers = Math.max(1, Math.floor(count));
    return this;
  }
  minVelocity(pxPerSec: number): this {
    this.config.minVelocity = Math.max(0, pxPerSec);
    return this;
  }
  minDistance(px: number): this {
    this.config.minDistance = Math.max(0, px);
    return this;
  }
}

export class ComposedGesture implements GestureDescriptor {
  readonly __openpeachGesture = true as const;
  readonly kind: 'simultaneous' | 'race' | 'exclusive';
  readonly config: Record<string, unknown> = { enabled: true };
  readonly callbacks: GestureCallbacks<any> = {};
  readonly children: GestureDescriptor[];

  constructor(kind: 'simultaneous' | 'race' | 'exclusive', gestures: GestureDescriptor[]) {
    this.kind = kind;
    this.children = gestures;
  }
}

export const Gesture = {
  Tap: (): TapGestureBuilder => new TapGestureBuilder(),
  Pan: (): PanGestureBuilder => new PanGestureBuilder(),
  Pinch: (): PinchGestureBuilder => new PinchGestureBuilder(),
  Rotation: (): RotationGestureBuilder => new RotationGestureBuilder(),
  LongPress: (): LongPressGestureBuilder => new LongPressGestureBuilder(),
  Fling: (): FlingGestureBuilder => new FlingGestureBuilder(),
  Simultaneous: (...gestures: GestureDescriptor[]): ComposedGesture =>
    new ComposedGesture('simultaneous', gestures),
  Race: (...gestures: GestureDescriptor[]): ComposedGesture =>
    new ComposedGesture('race', gestures),
  Exclusive: (...gestures: GestureDescriptor[]): ComposedGesture =>
    new ComposedGesture('exclusive', gestures),
};

// ============================================================================
// Runtime Gesture Runner (Multi-Touch + Race / Exclusive / Simultaneous)
// ============================================================================

export interface GestureRunner {
  readonly descriptor: GestureDescriptor;
  getState(): GestureHandlerState;
  handlePointerEvent(event: GesturePointerInput): void;
  tick(timestampMs: number): void;
  cancel(timestampMs?: number): void;
  reset(): void;
}

function normalizePointerType(
  raw: GesturePointerInput['type']
): 'pointerdown' | 'pointermove' | 'pointerup' | 'pointercancel' {
  return raw.toLowerCase() as 'pointerdown' | 'pointermove' | 'pointerup' | 'pointercancel';
}

function directionToMask(dir: SwipeDirection): number {
  switch (dir) {
    case 'right':
      return Directions.RIGHT;
    case 'left':
      return Directions.LEFT;
    case 'up':
      return Directions.UP;
    case 'down':
      return Directions.DOWN;
  }
}

function createLeafRunner(desc: GestureDescriptor): GestureRunner {
  let state: GestureHandlerState = State.UNDETERMINED;
  const pointers = new Map<
    number,
    { startX: number; startY: number; startTs: number; x: number; y: number; ts: number; vx: number; vy: number }
  >();
  let lastEvent: AnyGestureEvent = {
    state: State.UNDETERMINED,
    numberOfPointers: 0,
    x: 0,
    y: 0,
    absoluteX: 0,
    absoluteY: 0,
    timestampMs: 0,
    numberOfTaps: 0,
  };
  let tapCount = 0;
  let lastTapEndTs = 0;
  let prevScale = 1;
  let prevRotation = 0;
  let prevPanX = 0;
  let prevPanY = 0;
  let beganDispatched = false;
  let startedDispatched = false;
  let finalized = false;

  const cb = desc.callbacks;
  const isEnabled = () => desc.config.enabled !== false;

  const multiTracker =
    desc.kind === 'pinch' || desc.kind === 'rotation' || desc.kind === 'fling'
      ? new MultiTouchGestureTracker(
          {
            onPinch:
              desc.kind === 'pinch'
                ? (ev) => {
                    if (!isEnabled()) return;
                    const scaleChange = ev.scale - prevScale;
                    const evt: PinchEvent = {
                      state:
                        ev.state === 'began'
                          ? State.ACTIVE
                          : ev.state === 'changed'
                            ? State.ACTIVE
                            : ev.state === 'ended'
                              ? State.END
                              : State.CANCELLED,
                      scale: ev.scale,
                      scaleChange,
                      focalX: ev.focalX,
                      focalY: ev.focalY,
                      velocity: ev.velocity,
                      numberOfPointers: ev.numberOfPointers,
                      x: ev.focalX,
                      y: ev.focalY,
                      absoluteX: ev.focalX,
                      absoluteY: ev.focalY,
                      timestampMs: ev.timestampMs,
                    };
                    lastEvent = evt;
                    if (ev.state === 'began') {
                      prevScale = 1;
                      if (!beganDispatched) {
                        beganDispatched = true;
                        state = State.BEGAN;
                        cb.onBegin?.({ ...evt, state: State.BEGAN });
                      }
                      state = State.ACTIVE;
                      startedDispatched = true;
                      cb.onStart?.(evt);
                    } else if (ev.state === 'changed') {
                      prevScale = ev.scale;
                      state = State.ACTIVE;
                      cb.onUpdate?.(evt);
                      cb.onChange?.(evt);
                    } else if (ev.state === 'ended') {
                      prevScale = 1;
                      state = State.END;
                      cb.onEnd?.(evt, true);
                      if (!finalized) {
                        finalized = true;
                        cb.onFinalize?.(evt, true);
                      }
                    } else if (ev.state === 'cancelled') {
                      prevScale = 1;
                      state = State.CANCELLED;
                      if (startedDispatched) {
                        cb.onEnd?.(evt, false);
                      }
                      if (!finalized) {
                        finalized = true;
                        cb.onFinalize?.(evt, false);
                      }
                    }
                  }
                : undefined,
            onRotation:
              desc.kind === 'rotation'
                ? (ev) => {
                    if (!isEnabled()) return;
                    const rotationChange = ev.rotation - prevRotation;
                    const evt: RotationEvent = {
                      state:
                        ev.state === 'began'
                          ? State.ACTIVE
                          : ev.state === 'changed'
                            ? State.ACTIVE
                            : ev.state === 'ended'
                              ? State.END
                              : State.CANCELLED,
                      rotation: ev.rotation,
                      rotationChange,
                      anchorX: ev.anchorX,
                      anchorY: ev.anchorY,
                      velocity: ev.velocity,
                      numberOfPointers: ev.numberOfPointers,
                      x: ev.anchorX,
                      y: ev.anchorY,
                      absoluteX: ev.anchorX,
                      absoluteY: ev.anchorY,
                      timestampMs: ev.timestampMs,
                    };
                    lastEvent = evt;
                    if (ev.state === 'began') {
                      prevRotation = 0;
                      if (!beganDispatched) {
                        beganDispatched = true;
                        state = State.BEGAN;
                        cb.onBegin?.({ ...evt, state: State.BEGAN });
                      }
                      state = State.ACTIVE;
                      startedDispatched = true;
                      cb.onStart?.(evt);
                    } else if (ev.state === 'changed') {
                      prevRotation = ev.rotation;
                      state = State.ACTIVE;
                      cb.onUpdate?.(evt);
                      cb.onChange?.(evt);
                    } else if (ev.state === 'ended') {
                      prevRotation = 0;
                      state = State.END;
                      cb.onEnd?.(evt, true);
                      if (!finalized) {
                        finalized = true;
                        cb.onFinalize?.(evt, true);
                      }
                    } else if (ev.state === 'cancelled') {
                      prevRotation = 0;
                      state = State.CANCELLED;
                      if (startedDispatched) {
                        cb.onEnd?.(evt, false);
                      }
                      if (!finalized) {
                        finalized = true;
                        cb.onFinalize?.(evt, false);
                      }
                    }
                  }
                : undefined,
            onFling:
              desc.kind === 'fling'
                ? (ev) => {
                    if (!isEnabled()) return;
                    const allowedMask = Number(desc.config.direction ?? 15);
                    const requiredPointers = Number(desc.config.numberOfPointers ?? 1);
                    if (
                      (directionToMask(ev.direction) & allowedMask) === 0 ||
                      ev.numberOfPointers < requiredPointers
                    ) {
                      state = State.FAILED;
                      if (!finalized) {
                        finalized = true;
                        cb.onFinalize?.(
                          {
                            state: State.FAILED,
                            direction: ev.direction,
                            x: ev.x,
                            y: ev.y,
                            absoluteX: ev.x,
                            absoluteY: ev.y,
                            velocityX: ev.velocityX,
                            velocityY: ev.velocityY,
                            numberOfPointers: ev.numberOfPointers,
                            timestampMs: ev.timestampMs,
                          },
                          false
                        );
                      }
                      return;
                    }
                    const evt: FlingEvent = {
                      state: State.ACTIVE,
                      direction: ev.direction,
                      x: ev.x,
                      y: ev.y,
                      absoluteX: ev.x,
                      absoluteY: ev.y,
                      velocityX: ev.velocityX,
                      velocityY: ev.velocityY,
                      numberOfPointers: ev.numberOfPointers,
                      timestampMs: ev.timestampMs,
                    };
                    lastEvent = evt;
                    state = State.ACTIVE;
                    startedDispatched = true;
                    cb.onStart?.(evt);
                    state = State.END;
                    const endEvt: FlingEvent = { ...evt, state: State.END };
                    lastEvent = endEvt;
                    cb.onEnd?.(endEvt, true);
                    if (!finalized) {
                      finalized = true;
                      cb.onFinalize?.(endEvt, true);
                    }
                  }
                : undefined,
          },
          {
            flingMinVelocityPxPerSec: Number(desc.config.minVelocity ?? 450),
            flingMinDistancePx: Number(desc.config.minDistance ?? 30),
          }
        )
      : null;

  const resetCycle = () => {
    state = State.UNDETERMINED;
    beganDispatched = false;
    startedDispatched = false;
    finalized = false;
    prevScale = 1;
    prevRotation = 0;
  };

  const failOrCancel = (cancelState: GestureHandlerState, timestampMs: number) => {
    if (finalized) return;
    const wasActive = startedDispatched || state === State.ACTIVE;
    const hadBegan = beganDispatched || state === State.BEGAN;
    state = cancelState;
    const evt = { ...lastEvent, state: cancelState, timestampMs };
    lastEvent = evt;
    if (wasActive) {
      cb.onEnd?.(evt, false);
    }
    if (hadBegan || wasActive) {
      finalized = true;
      cb.onFinalize?.(evt, false);
    }
    pointers.clear();
    multiTracker?.reset();
  };

  return {
    descriptor: desc,
    getState: () => state,
    handlePointerEvent(input: GesturePointerInput) {
      if (!isEnabled()) return;
      const type = normalizePointerType(input.type);
      const id = input.pointerId ?? 1;
      const x = input.x ?? lastEvent.x;
      const y = input.y ?? lastEvent.y;
      const ts = input.timestampMs ?? Date.now();

      if (type === 'pointercancel') {
        cb.onTouchesCancelled?.({ ...lastEvent, state: State.CANCELLED, timestampMs: ts });
        if (multiTracker && (desc.kind === 'pinch' || desc.kind === 'rotation')) {
          multiTracker.pointerCancel(input.pointerId, ts);
          pointers.clear();
          if (!finalized && (beganDispatched || startedDispatched)) {
            failOrCancel(State.CANCELLED, ts);
          }
          return;
        }
        failOrCancel(State.CANCELLED, ts);
        return;
      }

      if (type === 'pointerdown') {
        if (pointers.size === 0) {
          resetCycle();
        }
        pointers.set(id, { startX: x, startY: y, startTs: ts, x, y, ts, vx: 0, vy: 0 });
        const base: BaseGestureEvent = {
          state: State.BEGAN,
          numberOfPointers: pointers.size,
          x,
          y,
          absoluteX: x,
          absoluteY: y,
          timestampMs: ts,
        };
        cb.onTouchesDown?.(base);

        if (desc.kind === 'pinch' || desc.kind === 'rotation') {
          if (!beganDispatched && pointers.size === 1) {
            beganDispatched = true;
            state = State.BEGAN;
            lastEvent =
              desc.kind === 'pinch'
                ? { ...base, scale: 1, scaleChange: 0, focalX: x, focalY: y, velocity: 0 }
                : { ...base, rotation: 0, rotationChange: 0, anchorX: x, anchorY: y, velocity: 0 };
            cb.onBegin?.(lastEvent);
          }
          multiTracker!.pointerDown(id, x, y, ts);
          return;
        }

        if (desc.kind === 'fling') {
          if (!beganDispatched) {
            beganDispatched = true;
            state = State.BEGAN;
            lastEvent = { ...base, direction: 'right', velocityX: 0, velocityY: 0 };
            cb.onBegin?.(lastEvent);
          }
          multiTracker!.pointerDown(id, x, y, ts);
          return;
        }

        if (desc.kind === 'pan') {
          prevPanX = x;
          prevPanY = y;
          if (!beganDispatched) {
            beganDispatched = true;
            state = State.BEGAN;
            lastEvent = {
              ...base,
              translationX: 0,
              translationY: 0,
              changeX: 0,
              changeY: 0,
              velocityX: 0,
              velocityY: 0,
            };
            cb.onBegin?.(lastEvent);
          }
          return;
        }

        if (desc.kind === 'tap') {
          if (ts - lastTapEndTs > Number(desc.config.maxDuration ?? 500)) {
            tapCount = 0;
          }
          if (!beganDispatched) {
            beganDispatched = true;
            state = State.BEGAN;
            lastEvent = { ...base, numberOfTaps: tapCount };
            cb.onBegin?.(lastEvent);
          }
          return;
        }

        if (desc.kind === 'longPress') {
          if (!beganDispatched) {
            beganDispatched = true;
            state = State.BEGAN;
            lastEvent = { ...base, duration: 0 };
            cb.onBegin?.(lastEvent);
          }
          return;
        }
        return;
      }

      if (type === 'pointermove') {
        const ptr = pointers.get(id);
        if (!ptr) return;
        const dtMs = Math.max(1, ts - ptr.ts);
        const instVx = ((x - ptr.x) / dtMs) * 1000;
        const instVy = ((y - ptr.y) / dtMs) * 1000;
        ptr.vx = ptr.vx === 0 ? instVx : ptr.vx * 0.3 + instVx * 0.7;
        ptr.vy = ptr.vy === 0 ? instVy : ptr.vy * 0.3 + instVy * 0.7;
        ptr.x = x;
        ptr.y = y;
        ptr.ts = ts;

        cb.onTouchesMove?.({
          state,
          numberOfPointers: pointers.size,
          x,
          y,
          absoluteX: x,
          absoluteY: y,
          timestampMs: ts,
        });

        if (desc.kind === 'pinch' || desc.kind === 'rotation' || desc.kind === 'fling') {
          multiTracker!.pointerMove(id, x, y, ts);
          return;
        }

        const dx = x - ptr.startX;
        const dy = y - ptr.startY;
        const dist = Math.hypot(dx, dy);

        if (desc.kind === 'tap') {
          const maxDist = Number(desc.config.maxDistance ?? 10);
          if (dist > maxDist && state === State.BEGAN) {
            failOrCancel(State.FAILED, ts);
          }
          return;
        }

        if (desc.kind === 'longPress') {
          const maxDist = Number(desc.config.maxDistance ?? 10);
          if (dist > maxDist && state === State.BEGAN) {
            failOrCancel(State.FAILED, ts);
          }
          return;
        }

        if (desc.kind === 'pan') {
          const minDist = Number(desc.config.minDistance ?? 10);
          const minPtrs = Number(desc.config.minPointers ?? 1);
          const maxPtrs = Number(desc.config.maxPointers ?? 10);
          const changeX = x - prevPanX;
          const changeY = y - prevPanY;
          prevPanX = x;
          prevPanY = y;

          const evt: PanEvent = {
            state: State.ACTIVE,
            numberOfPointers: pointers.size,
            x,
            y,
            absoluteX: x,
            absoluteY: y,
            translationX: dx,
            translationY: dy,
            changeX,
            changeY,
            velocityX: ptr.vx,
            velocityY: ptr.vy,
            timestampMs: ts,
          };
          lastEvent = evt;

          if (
            !startedDispatched &&
            pointers.size >= minPtrs &&
            pointers.size <= maxPtrs &&
            dist >= minDist
          ) {
            state = State.ACTIVE;
            startedDispatched = true;
            cb.onStart?.(evt);
            cb.onUpdate?.(evt);
            cb.onChange?.(evt);
          } else if (startedDispatched) {
            state = State.ACTIVE;
            cb.onUpdate?.(evt);
            cb.onChange?.(evt);
          }
        }
        return;
      }

      if (type === 'pointerup') {
        const ptr = pointers.get(id);
        if (!ptr) return;

        cb.onTouchesUp?.({
          state,
          numberOfPointers: Math.max(0, pointers.size - 1),
          x,
          y,
          absoluteX: x,
          absoluteY: y,
          timestampMs: ts,
        });

        if (desc.kind === 'pinch' || desc.kind === 'rotation') {
          pointers.delete(id);
          multiTracker!.pointerUp(id, x, y, ts);
          if (pointers.size === 0 && !finalized && beganDispatched && !startedDispatched) {
            failOrCancel(State.FAILED, ts);
          }
          return;
        }

        if (desc.kind === 'fling') {
          pointers.delete(id);
          multiTracker!.pointerUp(id, x, y, ts);
          if (pointers.size === 0 && !finalized && beganDispatched) {
            failOrCancel(State.FAILED, ts);
          }
          return;
        }

        const dx = x - ptr.startX;
        const dy = y - ptr.startY;
        const dist = Math.hypot(dx, dy);
        const duration = Math.max(0, ts - ptr.startTs);
        pointers.delete(id);

        if (desc.kind === 'pan') {
          const evt: PanEvent = {
            state: startedDispatched ? State.END : State.FAILED,
            numberOfPointers: pointers.size,
            x,
            y,
            absoluteX: x,
            absoluteY: y,
            translationX: dx,
            translationY: dy,
            changeX: 0,
            changeY: 0,
            velocityX: ptr.vx,
            velocityY: ptr.vy,
            timestampMs: ts,
          };
          lastEvent = evt;
          if (startedDispatched) {
            state = State.END;
            cb.onEnd?.(evt, true);
            if (!finalized) {
              finalized = true;
              cb.onFinalize?.(evt, true);
            }
          } else {
            state = State.FAILED;
            if (!finalized) {
              finalized = true;
              cb.onFinalize?.(evt, false);
            }
          }
          return;
        }

        if (desc.kind === 'tap') {
          const maxDist = Number(desc.config.maxDistance ?? 10);
          const maxDur = Number(desc.config.maxDuration ?? 500);
          const requiredTaps = Number(desc.config.numberOfTaps ?? 1);
          if (dist <= maxDist && duration <= maxDur && state !== State.FAILED) {
            tapCount += 1;
            lastTapEndTs = ts;
            if (tapCount >= requiredTaps) {
              const evt: TapEvent = {
                state: State.ACTIVE,
                numberOfPointers: 0,
                x,
                y,
                absoluteX: x,
                absoluteY: y,
                numberOfTaps: tapCount,
                timestampMs: ts,
              };
              lastEvent = evt;
              state = State.ACTIVE;
              startedDispatched = true;
              cb.onStart?.(evt);
              state = State.END;
              const endEvt: TapEvent = { ...evt, state: State.END };
              lastEvent = endEvt;
              cb.onEnd?.(endEvt, true);
              if (!finalized) {
                finalized = true;
                cb.onFinalize?.(endEvt, true);
              }
              tapCount = 0;
            }
          } else {
            tapCount = 0;
            failOrCancel(State.FAILED, ts);
          }
          return;
        }

        if (desc.kind === 'longPress') {
          const minDur = Number(desc.config.minDuration ?? 500);
          const maxDist = Number(desc.config.maxDistance ?? 10);
          if (!startedDispatched && dist <= maxDist && duration >= minDur && state !== State.FAILED) {
            const startEvt: LongPressEvent = {
              state: State.ACTIVE,
              numberOfPointers: 0,
              x,
              y,
              absoluteX: x,
              absoluteY: y,
              duration,
              timestampMs: ts,
            };
            lastEvent = startEvt;
            state = State.ACTIVE;
            startedDispatched = true;
            cb.onStart?.(startEvt);
          }
          if (startedDispatched) {
            const endEvt: LongPressEvent = {
              state: State.END,
              numberOfPointers: 0,
              x,
              y,
              absoluteX: x,
              absoluteY: y,
              duration,
              timestampMs: ts,
            };
            lastEvent = endEvt;
            state = State.END;
            cb.onEnd?.(endEvt, true);
            if (!finalized) {
              finalized = true;
              cb.onFinalize?.(endEvt, true);
            }
          } else {
            failOrCancel(State.FAILED, ts);
          }
        }
      }
    },
    tick(timestampMs: number) {
      if (!isEnabled() || desc.kind !== 'longPress') return;
      if (state !== State.BEGAN || startedDispatched || pointers.size === 0) return;
      const ptr = Array.from(pointers.values())[0];
      if (!ptr) return;
      const minDur = Number(desc.config.minDuration ?? 500);
      const maxDist = Number(desc.config.maxDistance ?? 10);
      const duration = timestampMs - ptr.startTs;
      const dist = Math.hypot(ptr.x - ptr.startX, ptr.y - ptr.startY);
      if (duration >= minDur && dist <= maxDist) {
        const evt: LongPressEvent = {
          state: State.ACTIVE,
          numberOfPointers: pointers.size,
          x: ptr.x,
          y: ptr.y,
          absoluteX: ptr.x,
          absoluteY: ptr.y,
          duration,
          timestampMs,
        };
        lastEvent = evt;
        state = State.ACTIVE;
        startedDispatched = true;
        cb.onStart?.(evt);
      }
    },
    cancel(timestampMs: number = Date.now()) {
      failOrCancel(State.CANCELLED, timestampMs);
    },
    reset() {
      pointers.clear();
      multiTracker?.reset();
      tapCount = 0;
      resetCycle();
    },
  };
}

export function createGestureRunner(descriptor: GestureDescriptor): GestureRunner {
  if (
    descriptor.kind === 'simultaneous' ||
    descriptor.kind === 'race' ||
    descriptor.kind === 'exclusive'
  ) {
    const childRunners = (descriptor.children ?? []).map(createGestureRunner);
    let winnerIndex: number | null = null;
    const activePointerIds = new Set<number>();

    const getAggregateState = (): GestureHandlerState => {
      if (winnerIndex !== null) {
        return childRunners[winnerIndex]!.getState();
      }
      if (childRunners.some((r) => r.getState() === State.ACTIVE)) return State.ACTIVE;
      if (childRunners.some((r) => r.getState() === State.BEGAN)) return State.BEGAN;
      if (childRunners.some((r) => r.getState() === State.END)) return State.END;
      if (childRunners.every((r) => r.getState() === State.FAILED)) return State.FAILED;
      if (childRunners.some((r) => r.getState() === State.CANCELLED)) return State.CANCELLED;
      return State.UNDETERMINED;
    };

    return {
      descriptor,
      getState: getAggregateState,
      handlePointerEvent(event: GesturePointerInput) {
        const type = normalizePointerType(event.type);
        const id = event.pointerId ?? 1;
        const ts = event.timestampMs ?? Date.now();

        if (type === 'pointerdown' && activePointerIds.size === 0) {
          winnerIndex = null;
        }
        if (type === 'pointerdown') activePointerIds.add(id);
        else if (type === 'pointerup') activePointerIds.delete(id);
        else if (type === 'pointercancel') activePointerIds.clear();

        if (descriptor.kind === 'simultaneous') {
          for (const child of childRunners) {
            child.handlePointerEvent(event);
          }
          return;
        }

        if (descriptor.kind === 'race') {
          if (winnerIndex !== null) {
            childRunners[winnerIndex]!.handlePointerEvent(event);
            if (activePointerIds.size === 0) {
              winnerIndex = null;
            }
            return;
          }

          for (let i = 0; i < childRunners.length; i++) {
            const child = childRunners[i]!;
            child.handlePointerEvent(event);
            const st = child.getState();
            if (st === State.ACTIVE || st === State.END) {
              winnerIndex = i;
              for (let j = 0; j < childRunners.length; j++) {
                if (j !== i) {
                  childRunners[j]!.cancel(ts);
                }
              }
              break;
            }
          }
          if (activePointerIds.size === 0) {
            winnerIndex = null;
          }
          return;
        }

        // Exclusive: priority order — earlier gestures win; lower-priority only activates if earlier failed
        if (winnerIndex !== null) {
          childRunners[winnerIndex]!.handlePointerEvent(event);
          if (activePointerIds.size === 0) {
            winnerIndex = null;
          }
          return;
        }

        for (let i = 0; i < childRunners.length; i++) {
          const child = childRunners[i]!;
          const higherAllFailed = childRunners
            .slice(0, i)
            .every((higher) => higher.getState() === State.FAILED);
          if (!higherAllFailed && i > 0) {
            // Only forward non-activating events (like pointerdown) so lower-priority can track if higher fails
            if (type === 'pointerdown') {
              child.handlePointerEvent(event);
            }
            continue;
          }
          child.handlePointerEvent(event);
          const st = child.getState();
          if (st === State.ACTIVE || st === State.END) {
            winnerIndex = i;
            for (let j = 0; j < childRunners.length; j++) {
              if (j !== i) {
                childRunners[j]!.cancel(ts);
              }
            }
            break;
          }
        }
        if (activePointerIds.size === 0) {
          winnerIndex = null;
        }
      },
      tick(timestampMs: number) {
        if (descriptor.kind === 'race' && winnerIndex !== null) {
          childRunners[winnerIndex]!.tick(timestampMs);
          return;
        }
        for (let i = 0; i < childRunners.length; i++) {
          const child = childRunners[i]!;
          child.tick(timestampMs);
          if (
            (descriptor.kind === 'race' || descriptor.kind === 'exclusive') &&
            winnerIndex === null &&
            child.getState() === State.ACTIVE
          ) {
            winnerIndex = i;
            for (let j = 0; j < childRunners.length; j++) {
              if (j !== i) childRunners[j]!.cancel(timestampMs);
            }
            break;
          }
        }
      },
      cancel(timestampMs?: number) {
        activePointerIds.clear();
        winnerIndex = null;
        for (const child of childRunners) {
          child.cancel(timestampMs);
        }
      },
      reset() {
        activePointerIds.clear();
        winnerIndex = null;
        for (const child of childRunners) {
          child.reset();
        }
      },
    };
  }

  return createLeafRunner(descriptor);
}

const descriptorRunnerMap = new WeakMap<GestureDescriptor, GestureRunner>();

export function getOrCreateGestureRunner(
  target: GestureRunner | GestureDescriptor | { gesture?: GestureDescriptor | GestureRunner }
): GestureRunner | null {
  if (!target) return null;
  if ('handlePointerEvent' in target && typeof target.handlePointerEvent === 'function') {
    return target as GestureRunner;
  }
  if ('__openpeachGesture' in target && target.__openpeachGesture === true) {
    let runner = descriptorRunnerMap.get(target);
    if (!runner) {
      runner = createGestureRunner(target);
      descriptorRunnerMap.set(target, runner);
    }
    return runner;
  }
  if ('gesture' in target && target.gesture) {
    return getOrCreateGestureRunner(target.gesture);
  }
  return null;
}

export function dispatchGesturePointerEvent(
  target: GestureRunner | GestureDescriptor | { gesture?: GestureDescriptor | GestureRunner },
  event: GesturePointerInput
): void {
  const runner = getOrCreateGestureRunner(target);
  runner?.handlePointerEvent(event);
}

// ============================================================================
// React Components: GestureHandlerRootView & GestureDetector
// ============================================================================

export interface GestureHandlerRootViewProps {
  style?: Record<string, unknown> | Array<Record<string, unknown>>;
  testID?: string;
  children?: ReactNode;
  [key: string]: unknown;
}

export function GestureHandlerRootView({
  style,
  children,
  ...rest
}: GestureHandlerRootViewProps): ReactElement {
  const mergedStyle = Array.isArray(style)
    ? [{ flex: 1 }, ...style]
    : { flex: 1, ...(style ?? {}) };
  return React.createElement('View', { ...rest, style: mergedStyle }, children);
}

type HandlerEventProp = ((event: { nativeEvent: Record<string, unknown> }) => void) | AnimatedEvent | undefined;

export interface PanGestureHandlerProps {
  children?: ReactNode;
  enabled?: boolean;
  minDist?: number;
  minPointers?: number;
  maxPointers?: number;
  activeOffsetX?: number | [number, number];
  activeOffsetY?: number | [number, number];
  failOffsetX?: number | [number, number];
  failOffsetY?: number | [number, number];
  onGestureEvent?: HandlerEventProp;
  onHandlerStateChange?: HandlerEventProp;
  [key: string]: unknown;
}

function dispatchHandlerEvent(handler: HandlerEventProp, nativeEvent: Record<string, unknown>): void {
  if (!handler) return;
  // Animated.event(..., { useNativeDriver: true }) hands an AnimatedEvent to the handler prop.
  const fn = handler instanceof AnimatedEvent ? handler.__getHandler() : handler;
  fn({ nativeEvent });
}

/**
 * The pre-2.0 `PanGestureHandler` component (still exported by RNGH 2): it drives its child with a Pan
 * gesture and reports `onGestureEvent` updates and `onHandlerStateChange` transitions as
 * `{ nativeEvent }`, the shape @react-navigation/stack's Card consumes.
 */
export function PanGestureHandler(props: PanGestureHandlerProps): ReactElement {
  const { children, enabled = true, onGestureEvent, onHandlerStateChange } = props;
  const gesture = useMemo(() => {
    let state: GestureHandlerState = State.UNDETERMINED;
    const transition = (event: PanEvent, next: GestureHandlerState) => {
      const oldState = state;
      state = next;
      dispatchHandlerEvent(onHandlerStateChange, { ...event, state: next, oldState });
    };
    const pan = Gesture.Pan().enabled(enabled);
    if (props.minDist !== undefined) pan.minDistance(props.minDist);
    if (props.minPointers !== undefined) pan.minPointers(props.minPointers);
    if (props.maxPointers !== undefined) pan.maxPointers(props.maxPointers);
    if (props.activeOffsetX !== undefined) pan.activeOffsetX(props.activeOffsetX);
    if (props.activeOffsetY !== undefined) pan.activeOffsetY(props.activeOffsetY);
    if (props.failOffsetX !== undefined) pan.failOffsetX(props.failOffsetX);
    if (props.failOffsetY !== undefined) pan.failOffsetY(props.failOffsetY);
    return pan
      .onBegin((e) => transition(e, State.BEGAN))
      .onStart((e) => transition(e, State.ACTIVE))
      .onUpdate((e) => dispatchHandlerEvent(onGestureEvent, { ...e, state: State.ACTIVE }))
      .onEnd((e, success) => transition(e, success ? State.END : State.FAILED));
  }, [
    enabled,
    onGestureEvent,
    onHandlerStateChange,
    props.minDist,
    props.minPointers,
    props.maxPointers,
    props.activeOffsetX,
    props.activeOffsetY,
    props.failOffsetX,
    props.failOffsetY,
  ]);
  return GestureDetector({ gesture, children });
}

export interface GestureDetectorProps {
  gesture: GestureDescriptor;
  children?: ReactNode;
}

export function GestureDetector({ gesture, children }: GestureDetectorProps): ReactElement {
  const runnerRef = useRef<GestureRunner | null>(null);
  if (!runnerRef.current || runnerRef.current.descriptor !== gesture) {
    runnerRef.current = getOrCreateGestureRunner(gesture) ?? createGestureRunner(gesture);
  }

  if (isValidElement(children)) {
    return cloneElement(children as ReactElement<any>, {
      gesture: runnerRef.current,
    });
  }
  return React.createElement('View', { gesture: runnerRef.current }, children);
}

export function useTapGesture(config?: Record<string, any>): GestureDescriptor {
  const g = Gesture.Tap();
  if (config?.numberOfTaps != null) g.numberOfTaps(config.numberOfTaps);
  if (typeof config?.onStart === 'function') g.onStart(config.onStart);
  if (typeof config?.onEnd === 'function') g.onEnd(config.onEnd);
  return g;
}

export function usePanGesture(config?: Record<string, any>): GestureDescriptor {
  const g = Gesture.Pan();
  if (typeof config?.onBegin === 'function') g.onBegin(config.onBegin);
  if (typeof config?.onStart === 'function') g.onStart(config.onStart);
  if (typeof config?.onUpdate === 'function') g.onUpdate(config.onUpdate);
  if (typeof config?.onChange === 'function') g.onChange(config.onChange);
  if (typeof config?.onEnd === 'function') g.onEnd(config.onEnd);
  if (typeof config?.onFinalize === 'function') g.onFinalize(config.onFinalize);
  return g;
}

export function usePinchGesture(config?: Record<string, any>): GestureDescriptor {
  const g = Gesture.Pinch();
  if (typeof config?.onUpdate === 'function') g.onUpdate(config.onUpdate);
  if (typeof config?.onEnd === 'function') g.onEnd(config.onEnd);
  return g;
}

export function useRotationGesture(config?: Record<string, any>): GestureDescriptor {
  const g = Gesture.Rotation();
  if (typeof config?.onUpdate === 'function') g.onUpdate(config.onUpdate);
  if (typeof config?.onEnd === 'function') g.onEnd(config.onEnd);
  return g;
}

export function useLongPressGesture(config?: Record<string, any>): GestureDescriptor {
  const g = Gesture.LongPress();
  if (typeof config?.onStart === 'function') g.onStart(config.onStart);
  if (typeof config?.onEnd === 'function') g.onEnd(config.onEnd);
  return g;
}

export function useFlingGesture(config?: Record<string, any>): GestureDescriptor {
  const g = Gesture.Fling();
  if (typeof config?.onEnd === 'function') g.onEnd(config.onEnd);
  return g;
}

export function useSimultaneousGestures(...gestures: GestureDescriptor[]): GestureDescriptor {
  return Gesture.Simultaneous(...gestures);
}

export function useExclusiveGestures(...gestures: GestureDescriptor[]): GestureDescriptor {
  return Gesture.Exclusive(...gestures);
}

export function useRaceGestures(...gestures: GestureDescriptor[]): GestureDescriptor {
  return Gesture.Race(...gestures);
}

// Standard React Native Gesture Handler component wrappers
function createPassthroughHost(hostType: string) {
  return function GesturePassthrough(props: Record<string, any>) {
    const { children, ...rest } = props ?? {};
    return React.createElement(hostType, rest, children);
  };
}

export const TouchableOpacity = createPassthroughHost('Pressable');
export const TouchableHighlight = createPassthroughHost('Pressable');
export const TouchableWithoutFeedback = createPassthroughHost('Pressable');
export const RectButton = createPassthroughHost('Pressable');
export const BorderlessButton = createPassthroughHost('Pressable');
export const BaseButton = createPassthroughHost('Pressable');
export const ScrollView = createPassthroughHost('ScrollView');
export const FlatList = createPassthroughHost('FlatList');
export const TextInput = createPassthroughHost('TextInput');

export default {
  Directions,
  State,
  Gesture,
  GestureHandlerRootView,
  GestureDetector,
  TouchableOpacity,
  TouchableHighlight,
  TouchableWithoutFeedback,
  RectButton,
  BorderlessButton,
  BaseButton,
  ScrollView,
  FlatList,
  TextInput,
  useTapGesture,
  usePanGesture,
  usePinchGesture,
  useRotationGesture,
  useLongPressGesture,
  useFlingGesture,
  useSimultaneousGestures,
  useExclusiveGestures,
  useRaceGestures,
  createGestureRunner,
  dispatchGesturePointerEvent,
};
