/**
 * OpenPeach Pointer Gesture Recognizer State Machine
 *
 * Unified state machine for `Tap`, `LongPress` (>= 500ms), `Pan` (delta + velocity),
 * and `Swipe` (left / right / up / down) gestures across FrameLoop and browser runtimes.
 */

export type GestureState =
  | 'idle'
  | 'possible'
  | 'began'
  | 'changed'
  | 'recognized'
  | 'ended'
  | 'cancelled';

export type SwipeDirection = 'left' | 'right' | 'up' | 'down';

export interface TapGestureEvent {
  type: 'tap';
  x: number;
  y: number;
  timestampMs: number;
}

export interface LongPressGestureEvent {
  type: 'longPress';
  state: 'recognized' | 'ended' | 'cancelled';
  x: number;
  y: number;
  durationMs: number;
  timestampMs: number;
}

export interface PanGestureEvent {
  type: 'pan';
  state: 'began' | 'changed' | 'ended' | 'cancelled';
  x: number;
  y: number;
  startX: number;
  startY: number;
  deltaX: number;
  deltaY: number;
  dx: number;
  dy: number;
  velocityX: number;
  velocityY: number;
  timestampMs: number;
}

export interface SwipeGestureEvent {
  type: 'swipe';
  direction: SwipeDirection;
  x: number;
  y: number;
  startX: number;
  startY: number;
  deltaX: number;
  deltaY: number;
  velocityX: number;
  velocityY: number;
  timestampMs: number;
}

export interface GestureRecognizerConfig {
  /** Minimum hold duration in ms before LongPress is recognized (default: 500). */
  longPressDurationMs?: number;
  /** Maximum pointer movement in px allowed for Tap / LongPress (default: 10). */
  tapSlopPx?: number;
  /** Distance threshold in px before Pan begins (default: 10). */
  panSlopPx?: number;
  /** Minimum displacement in px to classify a release as Swipe (default: 40). */
  swipeMinDistancePx?: number;
  /** Minimum speed in px/s to classify a release as Swipe (default: 250). */
  swipeMinVelocityPxPerSec?: number;
  /**
   * Trailing window in ms of pointer samples used to estimate velocity (default: 100).
   * A pause longer than the window decays the release velocity to ~0, as on UIKit.
   */
  velocityWindowMs?: number;
}

export interface GestureRecognizerCallbacks {
  onTap?: (event: TapGestureEvent) => void;
  /**
   * Return `false` when no long-press handler consumed the event: the hold then
   * still ends as a Tap on release (RN Pressable fires onPress when onLongPress is unset).
   * Without an `onLongPress` callback a recognized long press is likewise unhandled.
   */
  onLongPress?: (event: LongPressGestureEvent) => void | boolean;
  onLongPressCancel?: (event: LongPressGestureEvent) => void;
  onPanStart?: (event: PanGestureEvent) => void;
  onPanMove?: (event: PanGestureEvent) => void;
  onPanEnd?: (event: PanGestureEvent) => void;
  onSwipe?: (event: SwipeGestureEvent) => void;
}

export interface GestureRecognizerSnapshot {
  state: GestureState;
  active: boolean;
  panning: boolean;
  longPressRecognized: boolean;
  startX: number;
  startY: number;
  lastX: number;
  lastY: number;
  velocityX: number;
  velocityY: number;
}

export class GestureRecognizer {
  readonly longPressDurationMs: number;
  readonly tapSlopPx: number;
  readonly panSlopPx: number;
  readonly swipeMinDistancePx: number;
  readonly swipeMinVelocityPxPerSec: number;
  readonly velocityWindowMs: number;

  private callbacks: GestureRecognizerCallbacks;
  private state: GestureState = 'idle';
  private active = false;
  private panning = false;
  private longPressRecognized = false;
  private longPressHandled = false;
  /** Recent pointer samples: every sample inside the velocity window plus one anchor before it. */
  private samples: Array<{ x: number; y: number; timestampMs: number }> = [];
  private startX = 0;
  private startY = 0;
  private startTimestampMs = 0;
  private lastX = 0;
  private lastY = 0;
  private velocityX = 0;
  private velocityY = 0;

  constructor(
    callbacks: GestureRecognizerCallbacks = {},
    config: GestureRecognizerConfig = {}
  ) {
    this.callbacks = callbacks;
    this.longPressDurationMs = config.longPressDurationMs ?? 500;
    this.tapSlopPx = config.tapSlopPx ?? 10;
    this.panSlopPx = config.panSlopPx ?? 10;
    this.swipeMinDistancePx = config.swipeMinDistancePx ?? 40;
    this.swipeMinVelocityPxPerSec = config.swipeMinVelocityPxPerSec ?? 250;
    this.velocityWindowMs = config.velocityWindowMs ?? 100;
  }

  /**
   * Records a pointer sample and re-estimates velocity from the displacement across
   * the trailing `velocityWindowMs` window, so a held-still finger reports ~0 px/s.
   */
  private recordSample(x: number, y: number, timestampMs: number): void {
    const samples = this.samples;
    samples.push({ x, y, timestampMs });
    const windowStartMs = timestampMs - this.velocityWindowMs;
    while (samples.length > 2 && samples[1]!.timestampMs < windowStartMs) samples.shift();

    const newest = samples[samples.length - 1]!;
    let anchor = samples[0]!;
    if (anchor.timestampMs < windowStartMs && samples.length > 2) anchor = samples[1]!;
    if (anchor === newest) {
      this.velocityX = 0;
      this.velocityY = 0;
      return;
    }
    const dtMs = Math.max(1, newest.timestampMs - anchor.timestampMs);
    this.velocityX = ((newest.x - anchor.x) / dtMs) * 1000;
    this.velocityY = ((newest.y - anchor.y) / dtMs) * 1000;
  }

  private recognizeLongPress(x: number, y: number, durationMs: number, timestampMs: number): void {
    this.longPressRecognized = true;
    this.state = 'recognized';
    const onLongPress = this.callbacks.onLongPress;
    this.longPressHandled =
      onLongPress !== undefined &&
      onLongPress({ type: 'longPress', state: 'recognized', x, y, durationMs, timestampMs }) !== false;
  }

  setCallbacks(callbacks: GestureRecognizerCallbacks): void {
    this.callbacks = callbacks;
  }

  getSnapshot(): GestureRecognizerSnapshot {
    return {
      state: this.state,
      active: this.active,
      panning: this.panning,
      longPressRecognized: this.longPressRecognized,
      startX: this.startX,
      startY: this.startY,
      lastX: this.lastX,
      lastY: this.lastY,
      velocityX: this.velocityX,
      velocityY: this.velocityY,
    };
  }

  pointerDown(x: number, y: number, timestampMs: number): void {
    this.active = true;
    this.panning = false;
    this.longPressRecognized = false;
    this.longPressHandled = false;
    this.samples = [{ x, y, timestampMs }];
    this.state = 'possible';
    this.startX = x;
    this.startY = y;
    this.startTimestampMs = timestampMs;
    this.lastX = x;
    this.lastY = y;
    this.velocityX = 0;
    this.velocityY = 0;
  }

  pointerMove(x: number, y: number, timestampMs: number): void {
    if (!this.active) return;

    this.recordSample(x, y, timestampMs);
    this.lastX = x;
    this.lastY = y;

    const deltaX = x - this.startX;
    const deltaY = y - this.startY;
    const dist = Math.hypot(deltaX, deltaY);

    if (!this.panning && dist >= this.panSlopPx) {
      if (!this.longPressRecognized) {
        this.callbacks.onLongPressCancel?.({
          type: 'longPress',
          state: 'cancelled',
          x,
          y,
          durationMs: Math.max(0, timestampMs - this.startTimestampMs),
          timestampMs,
        });
      }
      this.panning = true;
      this.state = 'began';
      const startEvt: PanGestureEvent = {
        type: 'pan',
        state: 'began',
        x,
        y,
        startX: this.startX,
        startY: this.startY,
        deltaX,
        deltaY,
        dx: deltaX,
        dy: deltaY,
        velocityX: this.velocityX,
        velocityY: this.velocityY,
        timestampMs,
      };
      this.callbacks.onPanStart?.(startEvt);
      this.state = 'changed';
      this.callbacks.onPanMove?.({ ...startEvt, state: 'changed' });
      return;
    }

    if (this.panning) {
      this.state = 'changed';
      this.callbacks.onPanMove?.({
        type: 'pan',
        state: 'changed',
        x,
        y,
        startX: this.startX,
        startY: this.startY,
        deltaX,
        deltaY,
        dx: deltaX,
        dy: deltaY,
        velocityX: this.velocityX,
        velocityY: this.velocityY,
        timestampMs,
      });
    }
  }

  /**
   * Advances timer-based gesture recognition (LongPress >= 500ms).
   */
  tick(timestampMs: number): void {
    if (!this.active || this.panning || this.longPressRecognized) return;
    const durationMs = timestampMs - this.startTimestampMs;
    if (durationMs >= this.longPressDurationMs) {
      const dist = Math.hypot(this.lastX - this.startX, this.lastY - this.startY);
      if (dist <= this.tapSlopPx) {
        this.recognizeLongPress(this.lastX, this.lastY, durationMs, timestampMs);
      }
    }
  }

  pointerUp(x: number, y: number, timestampMs: number): void {
    if (!this.active) return;

    this.recordSample(x, y, timestampMs);

    const deltaX = x - this.startX;
    const deltaY = y - this.startY;
    const dist = Math.hypot(deltaX, deltaY);
    const totalDurationMs = Math.max(0, timestampMs - this.startTimestampMs);

    const wasPanning = this.panning;

    // Also evaluate longPress if tick() was not called between pointerDown and pointerUp
    if (!wasPanning && !this.longPressRecognized && dist <= this.tapSlopPx && totalDurationMs >= this.longPressDurationMs) {
      this.recognizeLongPress(x, y, totalDurationMs, timestampMs);
    }
    const wasLongPress = this.longPressRecognized;
    const longPressHandled = this.longPressHandled;

    // Reset state before invoking terminal callbacks so re-entrant calls see clean state
    const startX = this.startX;
    const startY = this.startY;
    const vx = this.velocityX;
    const vy = this.velocityY;

    this.active = false;
    this.panning = false;
    this.longPressRecognized = false;
    this.longPressHandled = false;
    this.samples = [];
    this.state = 'ended';

    if (wasPanning) {
      this.callbacks.onPanEnd?.({
        type: 'pan',
        state: 'ended',
        x,
        y,
        startX,
        startY,
        deltaX,
        deltaY,
        dx: deltaX,
        dy: deltaY,
        velocityX: vx,
        velocityY: vy,
        timestampMs,
      });

      // A swipe needs both travel and release speed (UISwipeGestureRecognizer / RN fling):
      // a slow drag or a drag that paused before lift-off stays a plain pan.
      if (dist >= this.swipeMinDistancePx && Math.hypot(vx, vy) >= this.swipeMinVelocityPxPerSec) {
        const direction: SwipeDirection =
          Math.abs(deltaX) >= Math.abs(deltaY)
            ? deltaX > 0
              ? 'right'
              : 'left'
            : deltaY > 0
              ? 'down'
              : 'up';
        this.callbacks.onSwipe?.({
          type: 'swipe',
          direction,
          x,
          y,
          startX,
          startY,
          deltaX,
          deltaY,
          velocityX: vx,
          velocityY: vy,
          timestampMs,
        });
      }
      return;
    }

    if (wasLongPress && longPressHandled) {
      return;
    }

    if (dist <= this.tapSlopPx) {
      if (!wasLongPress) {
        this.callbacks.onLongPressCancel?.({
          type: 'longPress',
          state: 'cancelled',
          x,
          y,
          durationMs: totalDurationMs,
          timestampMs,
        });
      }
      this.callbacks.onTap?.({
        type: 'tap',
        x,
        y,
        timestampMs,
      });
    }
  }

  pointerCancel(timestampMs: number): void {
    if (!this.active) return;

    const wasPanning = this.panning;
    const wasLongPress = this.longPressRecognized;
    const startX = this.startX;
    const startY = this.startY;
    const x = this.lastX;
    const y = this.lastY;
    const deltaX = x - startX;
    const deltaY = y - startY;
    const durationMs = Math.max(0, timestampMs - this.startTimestampMs);

    this.active = false;
    this.panning = false;
    this.longPressRecognized = false;
    this.longPressHandled = false;
    this.samples = [];
    this.state = 'cancelled';

    if (wasPanning) {
      this.callbacks.onPanEnd?.({
        type: 'pan',
        state: 'cancelled',
        x,
        y,
        startX,
        startY,
        deltaX,
        deltaY,
        dx: deltaX,
        dy: deltaY,
        velocityX: 0,
        velocityY: 0,
        timestampMs,
      });
    } else if (!wasLongPress) {
      this.callbacks.onLongPressCancel?.({
        type: 'longPress',
        state: 'cancelled',
        x,
        y,
        durationMs,
        timestampMs,
      });
    }
  }

  reset(): void {
    this.active = false;
    this.panning = false;
    this.longPressRecognized = false;
    this.longPressHandled = false;
    this.samples = [];
    this.state = 'idle';
    this.velocityX = 0;
    this.velocityY = 0;
  }
}

// ============================================================================
// Multi-Touch Gesture Tracker (Pinch, Rotation, Velocity-Threshold Fling)
// ============================================================================

export interface PointerPoint {
  id: number;
  x: number;
  y: number;
  timestampMs: number;
}

export interface PinchGestureEvent {
  type: 'pinch';
  state: 'began' | 'changed' | 'ended' | 'cancelled';
  scale: number;
  velocity: number;
  focalX: number;
  focalY: number;
  numberOfPointers: number;
  timestampMs: number;
}

export interface RotationGestureEvent {
  type: 'rotation';
  state: 'began' | 'changed' | 'ended' | 'cancelled';
  rotation: number;
  velocity: number;
  anchorX: number;
  anchorY: number;
  numberOfPointers: number;
  timestampMs: number;
}

export interface FlingGestureEvent {
  type: 'fling';
  state: 'began' | 'recognized' | 'ended' | 'cancelled';
  direction: SwipeDirection;
  x: number;
  y: number;
  velocityX: number;
  velocityY: number;
  numberOfPointers: number;
  timestampMs: number;
}

export interface MultiTouchGestureCallbacks {
  onPinch?: (event: PinchGestureEvent) => void;
  onRotation?: (event: RotationGestureEvent) => void;
  onFling?: (event: FlingGestureEvent) => void;
}

export interface MultiTouchGestureConfig {
  /** Minimum release velocity in px/s to trigger Fling (default: 450). */
  flingMinVelocityPxPerSec?: number;
  /** Minimum displacement in px to trigger Fling (default: 30). */
  flingMinDistancePx?: number;
}

interface TrackedPointer {
  id: number;
  startX: number;
  startY: number;
  startTimestampMs: number;
  x: number;
  y: number;
  timestampMs: number;
  velocityX: number;
  velocityY: number;
}

function normalizeAngleDelta(delta: number): number {
  let d = delta;
  while (d > Math.PI) d -= 2 * Math.PI;
  while (d < -Math.PI) d += 2 * Math.PI;
  return d;
}

export class MultiTouchGestureTracker {
  readonly flingMinVelocityPxPerSec: number;
  readonly flingMinDistancePx: number;

  private callbacks: MultiTouchGestureCallbacks;
  private pointers = new Map<number, TrackedPointer>();
  private multiTouchActive = false;
  private hadMultiTouchInSequence = false;
  private initialDistance = 1;
  private lastAngle = 0;
  private accumulatedRotation = 0;
  private lastScale = 1;
  private lastMultiTimestampMs = 0;
  private lastFocalX = 0;
  private lastFocalY = 0;

  constructor(
    callbacks: MultiTouchGestureCallbacks = {},
    config: MultiTouchGestureConfig = {}
  ) {
    this.callbacks = callbacks;
    this.flingMinVelocityPxPerSec = config.flingMinVelocityPxPerSec ?? 450;
    this.flingMinDistancePx = config.flingMinDistancePx ?? 30;
  }

  getActivePointers(): PointerPoint[] {
    return Array.from(this.pointers.values()).map((p) => ({
      id: p.id,
      x: p.x,
      y: p.y,
      timestampMs: p.timestampMs,
    }));
  }

  getPointerCount(): number {
    return this.pointers.size;
  }

  pointerDown(id: number, x: number, y: number, timestampMs: number): void {
    this.pointers.set(id, {
      id,
      startX: x,
      startY: y,
      startTimestampMs: timestampMs,
      x,
      y,
      timestampMs,
      velocityX: 0,
      velocityY: 0,
    });

    if (this.pointers.size >= 2 && !this.multiTouchActive) {
      const [p1, p2] = Array.from(this.pointers.values());
      if (p1 && p2) {
        const dist = Math.hypot(p2.x - p1.x, p2.y - p1.y);
        const angle = Math.atan2(p2.y - p1.y, p2.x - p1.x);
        const focalX = (p1.x + p2.x) / 2;
        const focalY = (p1.y + p2.y) / 2;

        this.multiTouchActive = true;
        this.hadMultiTouchInSequence = true;
        this.initialDistance = dist > 1e-3 ? dist : 1;
        this.lastAngle = angle;
        this.accumulatedRotation = 0;
        this.lastScale = 1;
        this.lastMultiTimestampMs = timestampMs;
        this.lastFocalX = focalX;
        this.lastFocalY = focalY;

        this.callbacks.onPinch?.({
          type: 'pinch',
          state: 'began',
          scale: 1,
          velocity: 0,
          focalX,
          focalY,
          numberOfPointers: this.pointers.size,
          timestampMs,
        });
        this.callbacks.onRotation?.({
          type: 'rotation',
          state: 'began',
          rotation: 0,
          velocity: 0,
          anchorX: focalX,
          anchorY: focalY,
          numberOfPointers: this.pointers.size,
          timestampMs,
        });
      }
    }
  }

  pointerMove(id: number, x: number, y: number, timestampMs: number): void {
    const ptr = this.pointers.get(id);
    if (!ptr) return;

    const dtMs = Math.max(1, timestampMs - ptr.timestampMs);
    const instVx = ((x - ptr.x) / dtMs) * 1000;
    const instVy = ((y - ptr.y) / dtMs) * 1000;
    ptr.velocityX = ptr.velocityX === 0 ? instVx : ptr.velocityX * 0.3 + instVx * 0.7;
    ptr.velocityY = ptr.velocityY === 0 ? instVy : ptr.velocityY * 0.3 + instVy * 0.7;
    ptr.x = x;
    ptr.y = y;
    ptr.timestampMs = timestampMs;

    if (this.multiTouchActive && this.pointers.size >= 2) {
      const [p1, p2] = Array.from(this.pointers.values());
      if (p1 && p2) {
        const dist = Math.hypot(p2.x - p1.x, p2.y - p1.y);
        const angle = Math.atan2(p2.y - p1.y, p2.x - p1.x);
        const focalX = (p1.x + p2.x) / 2;
        const focalY = (p1.y + p2.y) / 2;
        const scale = dist / this.initialDistance;
        const angleDelta = normalizeAngleDelta(angle - this.lastAngle);
        const nextRotation = this.accumulatedRotation + angleDelta;

        const dtSec = Math.max(0.001, (timestampMs - this.lastMultiTimestampMs) / 1000);
        const scaleVelocity = (scale - this.lastScale) / dtSec;
        const rotationVelocity = angleDelta / dtSec;

        this.lastAngle = angle;
        this.accumulatedRotation = nextRotation;
        this.lastScale = scale;
        this.lastMultiTimestampMs = timestampMs;
        this.lastFocalX = focalX;
        this.lastFocalY = focalY;

        this.callbacks.onPinch?.({
          type: 'pinch',
          state: 'changed',
          scale,
          velocity: scaleVelocity,
          focalX,
          focalY,
          numberOfPointers: this.pointers.size,
          timestampMs,
        });
        this.callbacks.onRotation?.({
          type: 'rotation',
          state: 'changed',
          rotation: nextRotation,
          velocity: rotationVelocity,
          anchorX: focalX,
          anchorY: focalY,
          numberOfPointers: this.pointers.size,
          timestampMs,
        });
      }
    }
  }

  pointerUp(id: number, x: number, y: number, timestampMs: number): void {
    const ptr = this.pointers.get(id);
    if (!ptr) return;

    const dtMs = timestampMs - ptr.timestampMs;
    if (dtMs > 0 && (x !== ptr.x || y !== ptr.y)) {
      const instVx = ((x - ptr.x) / dtMs) * 1000;
      const instVy = ((y - ptr.y) / dtMs) * 1000;
      ptr.velocityX = ptr.velocityX === 0 ? instVx : ptr.velocityX * 0.3 + instVx * 0.7;
      ptr.velocityY = ptr.velocityY === 0 ? instVy : ptr.velocityY * 0.3 + instVy * 0.7;
      ptr.x = x;
      ptr.y = y;
      ptr.timestampMs = timestampMs;
    }

    const pointerCountBeforeUp = this.pointers.size;
    this.pointers.delete(id);

    if (this.multiTouchActive && this.pointers.size < 2) {
      const finalScale = this.lastScale;
      const finalRotation = this.accumulatedRotation;
      const focalX = this.lastFocalX;
      const focalY = this.lastFocalY;
      this.multiTouchActive = false;

      this.callbacks.onPinch?.({
        type: 'pinch',
        state: 'ended',
        scale: finalScale,
        velocity: 0,
        focalX,
        focalY,
        numberOfPointers: this.pointers.size,
        timestampMs,
      });
      this.callbacks.onRotation?.({
        type: 'rotation',
        state: 'ended',
        rotation: finalRotation,
        velocity: 0,
        anchorX: focalX,
        anchorY: focalY,
        numberOfPointers: this.pointers.size,
        timestampMs,
      });
      return;
    }

    // Velocity-threshold Fling detection on release (only for pure single-pointer sequences)
    if (!this.multiTouchActive && !this.hadMultiTouchInSequence) {
      const deltaX = ptr.x - ptr.startX;
      const deltaY = ptr.y - ptr.startY;
      const dist = Math.hypot(deltaX, deltaY);
      const totalDurationMs = Math.max(1, timestampMs - ptr.startTimestampMs);
      const avgSpeed = (dist / totalDurationMs) * 1000;
      const peakSpeed = Math.max(Math.hypot(ptr.velocityX, ptr.velocityY), avgSpeed);

      if (dist >= this.flingMinDistancePx && peakSpeed >= this.flingMinVelocityPxPerSec) {
        const direction: SwipeDirection =
          Math.abs(deltaX) >= Math.abs(deltaY)
            ? deltaX >= 0
              ? 'right'
              : 'left'
            : deltaY >= 0
              ? 'down'
              : 'up';
        this.callbacks.onFling?.({
          type: 'fling',
          state: 'recognized',
          direction,
          x: ptr.x,
          y: ptr.y,
          velocityX: ptr.velocityX,
          velocityY: ptr.velocityY,
          numberOfPointers: pointerCountBeforeUp,
          timestampMs,
        });
      }
    }

    if (this.pointers.size === 0) {
      this.hadMultiTouchInSequence = false;
    }
  }

  pointerCancel(id?: number, timestampMs: number = Date.now()): void {
    if (id !== undefined) {
      this.pointers.delete(id);
    } else {
      this.pointers.clear();
    }

    if (this.multiTouchActive && this.pointers.size < 2) {
      const finalScale = this.lastScale;
      const finalRotation = this.accumulatedRotation;
      const focalX = this.lastFocalX;
      const focalY = this.lastFocalY;
      this.multiTouchActive = false;

      this.callbacks.onPinch?.({
        type: 'pinch',
        state: 'cancelled',
        scale: finalScale,
        velocity: 0,
        focalX,
        focalY,
        numberOfPointers: this.pointers.size,
        timestampMs,
      });
      this.callbacks.onRotation?.({
        type: 'rotation',
        state: 'cancelled',
        rotation: finalRotation,
        velocity: 0,
        anchorX: focalX,
        anchorY: focalY,
        numberOfPointers: this.pointers.size,
        timestampMs,
      });
    }
    if (this.pointers.size === 0) {
      this.hadMultiTouchInSequence = false;
    }
  }

  reset(): void {
    this.pointers.clear();
    this.multiTouchActive = false;
    this.hadMultiTouchInSequence = false;
    this.initialDistance = 1;
    this.lastAngle = 0;
    this.accumulatedRotation = 0;
    this.lastScale = 1;
    this.lastMultiTimestampMs = 0;
    this.lastFocalX = 0;
    this.lastFocalY = 0;
  }
}
