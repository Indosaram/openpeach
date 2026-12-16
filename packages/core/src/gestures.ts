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
}

export interface GestureRecognizerCallbacks {
  onTap?: (event: TapGestureEvent) => void;
  onLongPress?: (event: LongPressGestureEvent) => void;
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

  private callbacks: GestureRecognizerCallbacks;
  private state: GestureState = 'idle';
  private active = false;
  private panning = false;
  private longPressRecognized = false;
  private startX = 0;
  private startY = 0;
  private startTimestampMs = 0;
  private lastX = 0;
  private lastY = 0;
  private lastTimestampMs = 0;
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
    this.state = 'possible';
    this.startX = x;
    this.startY = y;
    this.startTimestampMs = timestampMs;
    this.lastX = x;
    this.lastY = y;
    this.lastTimestampMs = timestampMs;
    this.velocityX = 0;
    this.velocityY = 0;
  }

  pointerMove(x: number, y: number, timestampMs: number): void {
    if (!this.active) return;

    const dtMs = Math.max(1, timestampMs - this.lastTimestampMs);
    const stepDx = x - this.lastX;
    const stepDy = y - this.lastY;
    const instVx = (stepDx / dtMs) * 1000;
    const instVy = (stepDy / dtMs) * 1000;

    if (this.panning) {
      this.velocityX = this.velocityX * 0.3 + instVx * 0.7;
      this.velocityY = this.velocityY * 0.3 + instVy * 0.7;
    } else {
      this.velocityX = instVx;
      this.velocityY = instVy;
    }

    this.lastX = x;
    this.lastY = y;
    this.lastTimestampMs = timestampMs;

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
        this.longPressRecognized = true;
        this.state = 'recognized';
        this.callbacks.onLongPress?.({
          type: 'longPress',
          state: 'recognized',
          x: this.lastX,
          y: this.lastY,
          durationMs,
          timestampMs,
        });
      }
    }
  }

  pointerUp(x: number, y: number, timestampMs: number): void {
    if (!this.active) return;

    const dtMs = timestampMs - this.lastTimestampMs;
    if (dtMs > 0 && (x !== this.lastX || y !== this.lastY)) {
      const instVx = ((x - this.lastX) / dtMs) * 1000;
      const instVy = ((y - this.lastY) / dtMs) * 1000;
      this.velocityX = this.velocityX * 0.3 + instVx * 0.7;
      this.velocityY = this.velocityY * 0.3 + instVy * 0.7;
    }

    const deltaX = x - this.startX;
    const deltaY = y - this.startY;
    const dist = Math.hypot(deltaX, deltaY);
    const totalDurationMs = Math.max(0, timestampMs - this.startTimestampMs);

    const wasPanning = this.panning;
    let wasLongPress = this.longPressRecognized;

    // Also evaluate longPress if tick() was not called between pointerDown and pointerUp
    if (!wasPanning && !wasLongPress && dist <= this.tapSlopPx && totalDurationMs >= this.longPressDurationMs) {
      wasLongPress = true;
      this.longPressRecognized = true;
      this.state = 'recognized';
      this.callbacks.onLongPress?.({
        type: 'longPress',
        state: 'recognized',
        x,
        y,
        durationMs: totalDurationMs,
        timestampMs,
      });
    }

    // Reset state before invoking terminal callbacks so re-entrant calls see clean state
    const startX = this.startX;
    const startY = this.startY;
    const vx = this.velocityX;
    const vy = this.velocityY;

    this.active = false;
    this.panning = false;
    this.longPressRecognized = false;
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

      const avgSpeed = totalDurationMs > 0 ? (dist / totalDurationMs) * 1000 : 0;
      const peakSpeed = Math.max(Math.hypot(vx, vy), avgSpeed);
      if (
        dist >= this.swipeMinDistancePx &&
        (peakSpeed >= this.swipeMinVelocityPxPerSec || dist >= this.swipeMinDistancePx * 1.5)
      ) {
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

    if (wasLongPress) {
      return;
    }

    if (dist <= this.tapSlopPx) {
      this.callbacks.onLongPressCancel?.({
        type: 'longPress',
        state: 'cancelled',
        x,
        y,
        durationMs: totalDurationMs,
        timestampMs,
      });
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
    this.state = 'idle';
    this.velocityX = 0;
    this.velocityY = 0;
  }
}
