/**
 * OpenPeach Deterministic Frame Loop
 *
 * Mirrors Peach's frame-loop contract:
 * 1. One shared frameNumber & displayTimestampMs per tick
 * 2. Drain input queue up to displayTimestampMs
 * 3. Step compositor-owned spring animations via native C++20 engine
 * 4. Compute model layout, synchronize presentation layer, and compute damage rects
 * 5. Emit deterministic frame snapshot & streamed FNV-1a sceneHash for QA verification
 */

import { nativeStepSpring, type SpringState } from './ffi.ts';
import {
  FocusManager,
  findNodeByFocusKey,
  findNodeKeyInTree,
  isFocusableNode,
} from './focus-manager.ts';
import {
  GestureRecognizer,
  type LongPressGestureEvent,
  type PanGestureEvent,
  type SwipeGestureEvent,
  type TapGestureEvent,
} from './gestures.ts';
import {
  computeDamageRects,
  computeLayout,
  hitTest,
  type DamageRect,
  type LayoutNode,
  type PresentationTransform,
  type Rect,
  type SceneNodeInput,
  type TimingAnimationConfig,
  type TimingEasing,
} from './scene.ts';
import {
  VIRTUAL_KEYBOARD_ROOT_TEST_ID,
  VirtualKeyboardController,
  buildVirtualKeyboardOverlay,
  computeVirtualKeyboardFrame,
  computeVirtualKeyboardHeight,
  globalVirtualKeyboardController,
  isVirtualKeyboardNodeTestId,
  resolveVirtualKeyboardKeyTap,
  type KeyboardControllerListener,
  type KeyboardEventName,
  type KeyboardEventPayload,
  type VirtualKeyboardMode,
  type VirtualKeyboardState,
} from './virtual-keyboard.ts';
import {
  stepScrollMomentum,
  type ScrollMomentumState,
  type ScrollPhysicsConfig,
} from './scroll-physics.ts';
import {
  DEVICE_PRESETS,
  REFERENCE_DEVICE_METRICS,
  resolveDevicePreset,
  type DeviceOS,
  type DeviceFormFactor,
  type DevicePreset,
  type DevicePresetId,
  type SafeAreaInsets,
} from './device-presets.ts';

export interface DeviceProfile {
  id?: string;
  name: string;
  os?: DeviceOS;
  formFactor?: DeviceFormFactor;
  width: number;
  height: number;
  scale: number;
  physicalWidth?: number;
  physicalHeight?: number;
  fps: number;
  statusBarHeight?: number;
  homeIndicatorHeight?: number;
  safeArea?: SafeAreaInsets;
}

export const DEVICE_PROFILES: Record<string, DeviceProfile> = {
  'iphone-17-pro': {
    id: DEVICE_PRESETS['iphone-17-pro'].id,
    name: DEVICE_PRESETS['iphone-17-pro'].name,
    os: DEVICE_PRESETS['iphone-17-pro'].os,
    formFactor: DEVICE_PRESETS['iphone-17-pro'].formFactor,
    width: DEVICE_PRESETS['iphone-17-pro'].width,
    height: DEVICE_PRESETS['iphone-17-pro'].height,
    scale: DEVICE_PRESETS['iphone-17-pro'].scale,
    physicalWidth: DEVICE_PRESETS['iphone-17-pro'].physicalWidth,
    physicalHeight: DEVICE_PRESETS['iphone-17-pro'].physicalHeight,
    fps: DEVICE_PRESETS['iphone-17-pro'].fps,
    statusBarHeight: DEVICE_PRESETS['iphone-17-pro'].statusBarHeight,
    homeIndicatorHeight: DEVICE_PRESETS['iphone-17-pro'].homeIndicatorHeight,
    safeArea: { ...DEVICE_PRESETS['iphone-17-pro'].safeArea },
  },
  'iphone-12-pro': {
    id: DEVICE_PRESETS['iphone-12-pro'].id,
    name: DEVICE_PRESETS['iphone-12-pro'].name,
    os: DEVICE_PRESETS['iphone-12-pro'].os,
    formFactor: DEVICE_PRESETS['iphone-12-pro'].formFactor,
    width: DEVICE_PRESETS['iphone-12-pro'].width,
    height: DEVICE_PRESETS['iphone-12-pro'].height,
    scale: DEVICE_PRESETS['iphone-12-pro'].scale,
    physicalWidth: DEVICE_PRESETS['iphone-12-pro'].physicalWidth,
    physicalHeight: DEVICE_PRESETS['iphone-12-pro'].physicalHeight,
    fps: DEVICE_PRESETS['iphone-12-pro'].fps,
    statusBarHeight: DEVICE_PRESETS['iphone-12-pro'].statusBarHeight,
    homeIndicatorHeight: DEVICE_PRESETS['iphone-12-pro'].homeIndicatorHeight,
    safeArea: { ...DEVICE_PRESETS['iphone-12-pro'].safeArea },
  },
  'ipad-pro-11': {
    id: DEVICE_PRESETS['ipad-pro-11'].id,
    name: DEVICE_PRESETS['ipad-pro-11'].name,
    os: DEVICE_PRESETS['ipad-pro-11'].os,
    formFactor: DEVICE_PRESETS['ipad-pro-11'].formFactor,
    width: DEVICE_PRESETS['ipad-pro-11'].width,
    height: DEVICE_PRESETS['ipad-pro-11'].height,
    scale: DEVICE_PRESETS['ipad-pro-11'].scale,
    physicalWidth: DEVICE_PRESETS['ipad-pro-11'].physicalWidth,
    physicalHeight: DEVICE_PRESETS['ipad-pro-11'].physicalHeight,
    fps: DEVICE_PRESETS['ipad-pro-11'].fps,
    statusBarHeight: DEVICE_PRESETS['ipad-pro-11'].statusBarHeight,
    homeIndicatorHeight: DEVICE_PRESETS['ipad-pro-11'].homeIndicatorHeight,
    safeArea: { ...DEVICE_PRESETS['ipad-pro-11'].safeArea },
  },
  'pixel-9': {
    id: DEVICE_PRESETS['pixel-9'].id,
    name: DEVICE_PRESETS['pixel-9'].name,
    os: DEVICE_PRESETS['pixel-9'].os,
    formFactor: DEVICE_PRESETS['pixel-9'].formFactor,
    width: DEVICE_PRESETS['pixel-9'].width,
    height: DEVICE_PRESETS['pixel-9'].height,
    scale: DEVICE_PRESETS['pixel-9'].scale,
    physicalWidth: DEVICE_PRESETS['pixel-9'].physicalWidth,
    physicalHeight: DEVICE_PRESETS['pixel-9'].physicalHeight,
    fps: DEVICE_PRESETS['pixel-9'].fps,
    statusBarHeight: DEVICE_PRESETS['pixel-9'].statusBarHeight,
    homeIndicatorHeight: DEVICE_PRESETS['pixel-9'].homeIndicatorHeight,
    safeArea: { ...DEVICE_PRESETS['pixel-9'].safeArea },
  },
  'galaxy-note20': {
    id: DEVICE_PRESETS['galaxy-note20'].id,
    name: DEVICE_PRESETS['galaxy-note20'].name,
    os: DEVICE_PRESETS['galaxy-note20'].os,
    formFactor: DEVICE_PRESETS['galaxy-note20'].formFactor,
    width: DEVICE_PRESETS['galaxy-note20'].width,
    height: DEVICE_PRESETS['galaxy-note20'].height,
    scale: DEVICE_PRESETS['galaxy-note20'].scale,
    physicalWidth: DEVICE_PRESETS['galaxy-note20'].physicalWidth,
    physicalHeight: DEVICE_PRESETS['galaxy-note20'].physicalHeight,
    fps: DEVICE_PRESETS['galaxy-note20'].fps,
    statusBarHeight: DEVICE_PRESETS['galaxy-note20'].statusBarHeight,
    homeIndicatorHeight: DEVICE_PRESETS['galaxy-note20'].homeIndicatorHeight,
    safeArea: { ...DEVICE_PRESETS['galaxy-note20'].safeArea },
  },
  'macos-desktop': {
    id: DEVICE_PRESETS['macos-desktop'].id,
    name: DEVICE_PRESETS['macos-desktop'].name,
    os: DEVICE_PRESETS['macos-desktop'].os,
    formFactor: DEVICE_PRESETS['macos-desktop'].formFactor,
    width: DEVICE_PRESETS['macos-desktop'].width,
    height: DEVICE_PRESETS['macos-desktop'].height,
    scale: DEVICE_PRESETS['macos-desktop'].scale,
    physicalWidth: DEVICE_PRESETS['macos-desktop'].physicalWidth,
    physicalHeight: DEVICE_PRESETS['macos-desktop'].physicalHeight,
    fps: DEVICE_PRESETS['macos-desktop'].fps,
    statusBarHeight: DEVICE_PRESETS['macos-desktop'].statusBarHeight,
    homeIndicatorHeight: DEVICE_PRESETS['macos-desktop'].homeIndicatorHeight,
    safeArea: { ...DEVICE_PRESETS['macos-desktop'].safeArea },
  },
  'windows-desktop': {
    id: DEVICE_PRESETS['windows-desktop'].id,
    name: DEVICE_PRESETS['windows-desktop'].name,
    os: DEVICE_PRESETS['windows-desktop'].os,
    formFactor: DEVICE_PRESETS['windows-desktop'].formFactor,
    width: DEVICE_PRESETS['windows-desktop'].width,
    height: DEVICE_PRESETS['windows-desktop'].height,
    scale: DEVICE_PRESETS['windows-desktop'].scale,
    physicalWidth: DEVICE_PRESETS['windows-desktop'].physicalWidth,
    physicalHeight: DEVICE_PRESETS['windows-desktop'].physicalHeight,
    fps: DEVICE_PRESETS['windows-desktop'].fps,
    statusBarHeight: DEVICE_PRESETS['windows-desktop'].statusBarHeight,
    homeIndicatorHeight: DEVICE_PRESETS['windows-desktop'].homeIndicatorHeight,
    safeArea: { ...DEVICE_PRESETS['windows-desktop'].safeArea },
  },
  'iphone-se': {
    id: 'iphone-se',
    name: 'iPhone SE',
    os: 'ios',
    formFactor: 'phone',
    width: REFERENCE_DEVICE_METRICS['iphone-se-3'].width,
    height: REFERENCE_DEVICE_METRICS['iphone-se-3'].height,
    scale: REFERENCE_DEVICE_METRICS['iphone-se-3'].scale,
    physicalWidth: REFERENCE_DEVICE_METRICS['iphone-se-3'].physicalWidth,
    physicalHeight: REFERENCE_DEVICE_METRICS['iphone-se-3'].physicalHeight,
    fps: 60,
    statusBarHeight: REFERENCE_DEVICE_METRICS['iphone-se-3'].statusBarHeight,
    homeIndicatorHeight: REFERENCE_DEVICE_METRICS['iphone-se-3'].homeIndicatorHeight,
    safeArea: { ...REFERENCE_DEVICE_METRICS['iphone-se-3'].safeArea },
  },
};

export type InputEvent =
  | { type: 'tap'; x: number; y: number; timestampMs?: number }
  | { type: 'pointerDown'; x: number; y: number; timestampMs?: number }
  | { type: 'pointerMove'; x: number; y: number; timestampMs?: number }
  | { type: 'pointerUp'; x: number; y: number; timestampMs?: number }
  | { type: 'pointerCancel'; timestampMs?: number }
  | { type: 'text'; testID?: string; value: string; timestampMs?: number }
  | {
      type: 'key';
      key: string;
      shiftKey?: boolean;
      ctrlKey?: boolean;
      metaKey?: boolean;
      altKey?: boolean;
      timestampMs?: number;
    }
  | { type: 'compositionupdate'; value: string; timestampMs?: number }
  | { type: 'compositionend'; value: string; timestampMs?: number }
  | { type: 'selection'; selectionStart: number; selectionEnd?: number; timestampMs?: number }
  | { type: 'blur'; timestampMs?: number }
  | {
      type: 'scroll';
      testID?: string;
      x?: number;
      y?: number;
      deltaY: number;
      velocityY?: number;
      timestampMs?: number;
    }
  | {
      type: 'scrollEnd';
      testID?: string;
      x?: number;
      y?: number;
      velocityY: number;
      timestampMs?: number;
    };

interface QueuedInputEvent {
  type:
    | 'tap'
    | 'pointerDown'
    | 'pointerMove'
    | 'pointerUp'
    | 'pointerCancel'
    | 'text'
    | 'key'
    | 'compositionupdate'
    | 'compositionend'
    | 'selection'
    | 'blur'
    | 'scroll'
    | 'scrollEnd';
  x?: number;
  y?: number;
  testID?: string;
  value?: string;
  key?: string;
  shiftKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  selectionStart?: number;
  selectionEnd?: number;
  deltaY?: number;
  velocityY?: number;
  timestampMs: number;
}

/** Device environment handed to `renderRoot` each frame, so apps size themselves to the active profile. */
export interface RenderEnvironment {
  width: number;
  height: number;
  scale: number;
  safeArea: SafeAreaInsets;
}

/** Render environment of a device preset (default: the default preset), for rendering outside a FrameLoop. */
export function renderEnvironmentForDevice(device?: DevicePresetId | DevicePreset): RenderEnvironment {
  const preset = resolveDevicePreset(device);
  return { width: preset.width, height: preset.height, scale: preset.scale, safeArea: { ...preset.safeArea } };
}

export interface FrameLoopOptions {
  renderRoot: (environment: RenderEnvironment) => SceneNodeInput;
  profile?: string;
  deterministic?: boolean;
  /** When true, automatically appends the hit-testable iOS virtual keyboard overlay when a TextInput is focused. */
  virtualKeyboardOverlay?: boolean;
  /** Optional isolated keyboard controller (defaults to `globalVirtualKeyboardController`). */
  keyboardController?: VirtualKeyboardController;
}

export interface FrameSnapshot {
  frameNumber: number;
  displayTimestampMs: number;
  scene: LayoutNode;
  sceneHash: string;
  damageRects: DamageRect[];
  missedFrames: number;
}

export type FrameTickCallback = (dtMs: number, nowMs: number) => void;

export interface TimingTrackState {
  startValue: number;
  targetValue: number;
  currentValue: number;
  elapsedMs: number;
  durationMs: number;
  delayMs: number;
  easing: TimingEasing;
  settled: boolean;
}

const DEFAULT_TIMING: Required<TimingAnimationConfig> = {
  durationMs: 250,
  easing: 'easeInOut',
  delayMs: 0,
};

function applyTimingEasing(t: number, easing: TimingEasing): number {
  const clamped = Math.min(1, Math.max(0, t));
  switch (easing) {
    case 'linear':
      return clamped;
    case 'easeIn':
      return clamped * clamped;
    case 'easeOut':
      return 1 - (1 - clamped) * (1 - clamped);
    case 'easeInOut':
    default:
      return clamped < 0.5
        ? 2 * clamped * clamped
        : 1 - Math.pow(-2 * clamped + 2, 2) / 2;
  }
}

const ANIMATABLE_PROPS: readonly (keyof PresentationTransform)[] = [
  'translateX',
  'translateY',
  'scale',
  'scaleX',
  'scaleY',
  'rotate',
  'anchorX',
  'anchorY',
  'opacity',
];

const HASH_NULL = 0;
const HASH_FALSE = 1;
const HASH_TRUE = 2;
const HASH_STRING = 4;
const HASH_ARRAY = 5;
const HASH_OBJECT = 6;
const HASH_END = 7;

const FNV1A_OFFSET_BASIS = 2166136261;
const FNV1A_PRIME = 16777619;

const hashFloat = new Float64Array(1);
const hashFloatWords = new Uint32Array(hashFloat.buffer);

/**
 * Streaming 32-bit FNV-1a over the scene's hashed fields, folded one 32-bit word at a
 * time (numbers as their two float64 words, strings as UTF-16 code units, structure as
 * tags), so no per-frame JSON string or byte buffer is built.
 */
class SceneHasher {
  private h = FNV1A_OFFSET_BASIS | 0;

  reset(): void {
    this.h = FNV1A_OFFSET_BASIS | 0;
  }

  digest(): string {
    return (this.h >>> 0).toString(16).padStart(8, '0');
  }

  tag(word: number): void {
    this.h = Math.imul(this.h ^ word, FNV1A_PRIME);
  }

  number(n: number): void {
    if (!Number.isFinite(n)) {
      this.tag(HASH_NULL);
      return;
    }
    // `n + 0` folds -0 into 0.
    hashFloat[0] = n + 0;
    this.h = Math.imul(this.h ^ hashFloatWords[0]!, FNV1A_PRIME);
    this.h = Math.imul(this.h ^ hashFloatWords[1]!, FNV1A_PRIME);
  }

  string(s: string): void {
    let h = Math.imul(this.h ^ HASH_STRING, FNV1A_PRIME);
    h = Math.imul(h ^ s.length, FNV1A_PRIME);
    for (let i = 0; i < s.length; i++) {
      h = Math.imul(h ^ s.charCodeAt(i), FNV1A_PRIME);
    }
    this.h = h;
  }

  /** Generic JSON-like value: object keys in insertion order, undefined/function members skipped. */
  value(v: unknown): void {
    switch (typeof v) {
      case 'number':
        this.number(v);
        return;
      case 'string':
        this.string(v);
        return;
      case 'boolean':
        this.tag(v ? HASH_TRUE : HASH_FALSE);
        return;
      case 'bigint':
        this.string(v.toString());
        return;
      case 'object':
        break;
      default:
        this.tag(HASH_NULL);
        return;
    }
    if (v === null) {
      this.tag(HASH_NULL);
      return;
    }
    if (Array.isArray(v)) {
      this.tag(HASH_ARRAY);
      for (let i = 0; i < v.length; i++) this.value(v[i]);
      this.tag(HASH_END);
      return;
    }
    this.tag(HASH_OBJECT);
    const record = v as Record<string, unknown>;
    for (const key in record) {
      if (!Object.prototype.hasOwnProperty.call(record, key)) continue;
      const member = record[key];
      if (member === undefined || typeof member === 'function' || typeof member === 'symbol') {
        continue;
      }
      this.string(key);
      this.value(member);
    }
    this.tag(HASH_END);
  }

  /** Hashed node fields: type, id, text, focus/caret state, presentation rect + transform, glass, vectors, children. */
  node(node: LayoutNode | null): void {
    if (!node) {
      this.tag(HASH_NULL);
      return;
    }
    this.tag(HASH_OBJECT);
    this.value(node.type);
    this.value(node.testID ?? null);
    this.value(node.text ?? null);
    if (node.focused) {
      this.tag(HASH_TRUE);
      this.value(node.selectionStart ?? 0);
      this.value(node.selectionEnd ?? 0);
      this.tag(node.caretVisible ? HASH_TRUE : HASH_FALSE);
      this.value(node.composingText ?? '');
    } else {
      this.tag(HASH_FALSE);
    }
    const rect = node.presentationRect;
    this.number(rect.x);
    this.number(rect.y);
    this.number(rect.width);
    this.number(rect.height);
    const transform = node.presentationTransform;
    for (let i = 0; i < ANIMATABLE_PROPS.length; i++) {
      this.number(transform[ANIMATABLE_PROPS[i]!]);
    }
    this.value(node.glassEffect ?? null);
    this.value(node.vectorDrawList ?? node.props?.vectorDrawList ?? null);
    this.tag(HASH_ARRAY);
    const children = node.children;
    if (children) {
      for (let i = 0; i < children.length; i++) this.node(children[i]!);
    }
    this.tag(HASH_END);
  }
}

export class FrameLoop {
  renderRoot: (environment: RenderEnvironment) => SceneNodeInput;
  profile: DeviceProfile;
  deterministic: boolean;
  frameNumber = 0;
  displayTimestampMs = 0;
  missedFrames = 0;
  inputQueue: QueuedInputEvent[] = [];
  springs: Map<string, SpringState> = new Map();
  timings: Map<string, TimingTrackState> = new Map();
  scrollStates: Map<string, ScrollMomentumState> = new Map();
  scrollPhysicsConfig: ScrollPhysicsConfig = {};
  scene: LayoutNode | null = null;
  lastDamageRects: DamageRect[] = [];
  focusManager: FocusManager = new FocusManager();
  gestureRecognizer: GestureRecognizer;
  private activeGesturePath: LayoutNode[] = [];
  private _gestureArrestedScroll = false;
  private frameTickSubscribers: Set<FrameTickCallback> = new Set();
  private _visitedTrackKeys: Set<string> = new Set();
  private _trackPrevScene: LayoutNode | null = null;
  private _trackPrevIndex: Map<string, LayoutNode> | null = null;
  private _sceneHasher = new SceneHasher();
  private _lastLiveTickMs: number | null = null;
  virtualKeyboardOverlay: boolean;
  private _keyboardController: VirtualKeyboardController;
  private _keyboardVisible = false;
  private _keyboardShifted = false;
  private _keyboardMode: VirtualKeyboardMode = 'letters';
  private _keyboardListeners: Set<KeyboardControllerListener> = new Set();

  /** Active target refresh rate (Hz / fps) from the active device preset. */
  get targetFps(): number {
    return this.profile.fps;
  }

  /** Nominal frame budget in milliseconds (`1000 / profile.fps`, e.g. `8.333ms` at 120fps). */
  get frameDurationMs(): number {
    return 1000 / this.profile.fps;
  }

  /** Nominal frame duration in seconds (`1 / profile.fps`, e.g. `1/120s` on ProMotion). */
  get frameDurationSec(): number {
    return 1 / this.profile.fps;
  }

  get focusedTestId(): string | null {
    return this.focusManager.focusedTestID;
  }

  set focusedTestId(value: string | null) {
    this.focusManager.focusedTestID = value;
    this.focusManager.focusedNodeKey = value ? `id:${value}` : null;
    this._syncKeyboardState();
  }

  get keyboardVisible(): boolean {
    return this._keyboardVisible;
  }

  get keyboardHeight(): number {
    return this._keyboardVisible
      ? computeVirtualKeyboardHeight(this.profile.width, this.profile.height)
      : 0;
  }

  get keyboardFrame(): Rect {
    return computeVirtualKeyboardFrame(
      this.profile.width,
      this.profile.height,
      this._keyboardVisible
    );
  }

  getKeyboardState(): VirtualKeyboardState {
    return {
      visible: this._keyboardVisible,
      height: this.keyboardHeight,
      frame: this.keyboardFrame,
      shifted: this._keyboardShifted,
      mode: this._keyboardMode,
    };
  }

  subscribeKeyboard(listener: KeyboardControllerListener): () => void {
    this._keyboardListeners.add(listener);
    return () => {
      this._keyboardListeners.delete(listener);
    };
  }

  dismissKeyboard(): void {
    const currentFocusedNode = this.scene
      ? findNodeByFocusKey(this.scene, this.focusManager.focusedNodeKey)
      : null;
    this.focusManager.blur(currentFocusedNode);
    this._syncKeyboardState();
  }

  private _emitKeyboardEvent(event: KeyboardEventName, payload: KeyboardEventPayload): void {
    const state = this.getKeyboardState();
    for (const listener of Array.from(this._keyboardListeners)) {
      listener(event, payload, state);
    }
  }

  private _syncKeyboardState(): void {
    const shouldBeVisible = this.focusManager.focusedNodeKey !== null;
    if (shouldBeVisible && !this._keyboardVisible) {
      this._keyboardVisible = true;
      const payload = this._keyboardController.notifyShow(
        this.profile.width,
        this.profile.height,
        () => this.dismissKeyboard()
      );
      this._emitKeyboardEvent('keyboardWillShow', payload);
      this._emitKeyboardEvent('keyboardDidShow', payload);
    } else if (!shouldBeVisible && this._keyboardVisible) {
      this._keyboardVisible = false;
      this._keyboardShifted = false;
      const payload = this._keyboardController.notifyHide(
        this.profile.width,
        this.profile.height
      );
      this._emitKeyboardEvent('keyboardWillHide', payload);
      this._emitKeyboardEvent('keyboardDidHide', payload);
    }
  }

  constructor({
    renderRoot,
    profile = 'iphone-17-pro',
    deterministic = true,
    virtualKeyboardOverlay = false,
    keyboardController = globalVirtualKeyboardController,
  }: FrameLoopOptions) {
    this.renderRoot = renderRoot;
    this.profile = DEVICE_PROFILES[profile] ?? DEVICE_PROFILES['iphone-17-pro']!;
    this.deterministic = deterministic;
    this.virtualKeyboardOverlay = virtualKeyboardOverlay;
    this._keyboardController = keyboardController;
    this.gestureRecognizer = new GestureRecognizer({
      onTap: (e: TapGestureEvent) => this._handleRecognizedTap(e),
      onLongPress: (e: LongPressGestureEvent) => this._handleRecognizedLongPress(e),
      onPanStart: (e: PanGestureEvent) => this._handleRecognizedPan('onPanStart', e),
      onPanMove: (e: PanGestureEvent) => this._handleRecognizedPan('onPanMove', e),
      onPanEnd: (e: PanGestureEvent) => this._handleRecognizedPan('onPanEnd', e),
      onSwipe: (e: SwipeGestureEvent) => this._handleRecognizedSwipe(e),
    });

    // Initial mount commit
    this.step(0);
  }

  getScrollState(testID: string): ScrollMomentumState | null {
    const state = this.scrollStates.get(testID);
    return state ? { ...state } : null;
  }

  /**
   * Switches the active device profile at runtime and immediately re-computes layout.
   */
  setDeviceProfile(profile: DevicePresetId | DevicePreset | string): FrameSnapshot {
    const resolved =
      typeof profile === 'string' && DEVICE_PROFILES[profile]
        ? DEVICE_PROFILES[profile]!
        : (() => {
            const preset = resolveDevicePreset(profile);
            return DEVICE_PROFILES[preset.id]!;
          })();
    this.profile = {
      ...resolved,
      safeArea: resolved.safeArea ? { ...resolved.safeArea } : undefined,
    };
    return this.step(0);
  }

  setScrollMomentum(testID: string, state: ScrollMomentumState): void {
    this.scrollStates.set(testID, { ...state });
  }

  enqueueInput(event: InputEvent): void {
    this.inputQueue.push({
      ...event,
      timestampMs: event.timestampMs ?? this.displayTimestampMs,
    });
  }

  /**
   * Registers a callback invoked on every `step(dtMs)` tick with `(dtMs, nowMs)`
   * before `renderRoot()` is evaluated. Returns an idempotent unsubscribe function.
   */
  subscribeFrameTick(cb: FrameTickCallback): () => void {
    this.frameTickSubscribers.add(cb);
    return () => {
      this.frameTickSubscribers.delete(cb);
    };
  }

  /**
   * Paces a live tick against the active device preset's `fps` using monotonic wall/host timestamps.
   * On the first live tick (or non-increasing timestamp), advances by one nominal frame (`frameDurationMs`).
   */
  stepLive(nowMs: number = performance.now()): FrameSnapshot {
    const safeNow = typeof nowMs === 'number' && Number.isFinite(nowMs) ? nowMs : performance.now();
    const dtMs =
      this._lastLiveTickMs !== null && safeNow > this._lastLiveTickMs
        ? safeNow - this._lastLiveTickMs
        : this.frameDurationMs;
    this._lastLiveTickMs = safeNow;
    return this.step(dtMs);
  }

  /**
   * Advances the simulator by one frame (defaults to `1000 / this.profile.fps` ms:
   * ~8.3333ms at 120fps on ProMotion presets, ~16.6667ms at 60fps on 60Hz presets).
   */
  step(dtMs: number = this.frameDurationMs): FrameSnapshot {
    const safeDtMs = typeof dtMs === 'number' && Number.isFinite(dtMs) && dtMs >= 0 ? dtMs : 0;
    const frameBudgetMs = this.frameDurationMs;
    if (this.frameNumber > 0 && safeDtMs > frameBudgetMs * 1.5) {
      this.missedFrames += Math.max(1, Math.floor(safeDtMs / frameBudgetMs) - 1);
    }

    this.frameNumber += 1;
    this.displayTimestampMs = Math.round((this.displayTimestampMs + safeDtMs) * 1000) / 1000;

    // 0. Notify frame tick subscribers before input/render
    if (this.frameTickSubscribers.size > 0) {
      const subscribers = Array.from(this.frameTickSubscribers);
      for (const cb of subscribers) {
        if (this.frameTickSubscribers.has(cb)) {
          cb(safeDtMs, this.displayTimestampMs);
        }
      }
    }

    // 1. Drain input queue up to displayTimestampMs
    const pending: QueuedInputEvent[] = [];
    const deferred: QueuedInputEvent[] = [];
    for (const evt of this.inputQueue) {
      (evt.timestampMs <= this.displayTimestampMs ? pending : deferred).push(evt);
    }
    this.inputQueue = deferred;

    for (const evt of pending) {
      this._dispatchInput(evt);
    }

    // 1a. Advance timer-based gesture recognizers (e.g. LongPress >= 500ms)
    this.gestureRecognizer.tick(this.displayTimestampMs);

    // 1a-kbd. Synchronize virtual keyboard state with any focus/blur transitions
    this._syncKeyboardState();

    // 1b. Step active inertial scroll momentum & rubber-band bounce-back
    const dtSec = safeDtMs / 1000;
    if (safeDtMs > 0 && this.scrollStates.size > 0) {
      this._stepScrollMomentumStates(dtSec);
    }

    // 2. Render app tree & compute model layout
    const prevScene = this.scene;
    const rawTree = this.renderRoot({
      width: this.profile.width,
      height: this.profile.height,
      scale: this.profile.scale,
      safeArea: { ...(this.profile.safeArea ?? resolveDevicePreset(this.profile.id).safeArea) },
    });
    if (this.scrollStates.size > 0) {
      this._applyActiveScrollOverrides(rawTree);
    }
    const activeKbFrame = this._keyboardVisible ? this.keyboardFrame : undefined;
    if (this.virtualKeyboardOverlay && this._keyboardVisible) {
      const existingChildren = rawTree.children ?? [];
      const alreadyHasKeyboard = existingChildren.some(
        (c) => c.testID === VIRTUAL_KEYBOARD_ROOT_TEST_ID
      );
      if (!alreadyHasKeyboard) {
        rawTree.children = [
          ...existingChildren,
          buildVirtualKeyboardOverlay({
            width: this.profile.width,
            height: this.profile.height,
            colorScheme: rawTree.theme?.colorScheme,
            shifted: this._keyboardShifted,
            mode: this._keyboardMode,
          }),
        ];
      }
    }
    const laidOut = computeLayout(
      rawTree,
      {
        x: 0,
        y: 0,
        width: this.profile.width,
        height: this.profile.height,
      },
      {
        keyboardFrame: activeKbFrame,
        keyboardHeight: this.keyboardHeight,
      }
    );

    // 3. Step spring + timing animations on presentation layer (compositor-owned)
    this._stepPresentationAnimations(laidOut, prevScene, dtSec, safeDtMs);

    // 3b. Update caret blink and synchronize focus/selection state onto the laid-out scene
    this.focusManager.updateBlink(this.displayTimestampMs);
    this.focusManager.syncNodeFocusProps(laidOut);

    // 4. Compute damage rects between previous and current frame
    const damageRects = computeDamageRects(prevScene, laidOut);

    this.scene = laidOut;
    this.lastDamageRects = damageRects;

    return {
      frameNumber: this.frameNumber,
      displayTimestampMs: this.displayTimestampMs,
      scene: this.scene,
      sceneHash: this.computeSceneHash(),
      damageRects,
      missedFrames: this.missedFrames,
    };
  }

  private _dispatchInput(evt: QueuedInputEvent): void {
    if (!this.scene) return;

    const currentFocusedNode = findNodeByFocusKey(
      this.scene,
      this.focusManager.focusedNodeKey
    );

    if (evt.type === 'tap' && evt.x != null && evt.y != null) {
      const target = hitTest(this.scene, evt.x, evt.y, true);
      const path = target ? this._findNodePath(this.scene, target) : [];
      if (this._handleVirtualKeyboardTap(path, currentFocusedNode)) {
        return;
      }
      if (this._arrestCoastingScrollAncestors(path)) {
        // Real iOS UIScrollView behavior: tapping while coasting arrests deceleration
        // at the current offset and swallows row/control activation.
        return;
      }
      if (target && isFocusableNode(target)) {
        const nodeKey = findNodeKeyInTree(this.scene, target) ?? undefined;
        this.focusManager.focus(target, nodeKey, this.displayTimestampMs, currentFocusedNode);
      } else {
        this.focusManager.blur(currentFocusedNode);
      }
      this._syncKeyboardState();
      if (target && typeof target.onPress === 'function') {
        target.onPress({ x: evt.x, y: evt.y, frameNumber: this.frameNumber });
      }
    } else if (evt.type === 'pointerDown' && evt.x != null && evt.y != null) {
      const target = hitTest(this.scene, evt.x, evt.y, true);
      this.activeGesturePath = target ? this._findNodePath(this.scene, target) : [];
      this._gestureArrestedScroll = this._arrestCoastingScrollAncestors(this.activeGesturePath);
      this.gestureRecognizer.pointerDown(evt.x, evt.y, evt.timestampMs);
    } else if (evt.type === 'pointerMove' && evt.x != null && evt.y != null) {
      this.gestureRecognizer.pointerMove(evt.x, evt.y, evt.timestampMs);
    } else if (evt.type === 'pointerUp' && evt.x != null && evt.y != null) {
      this.gestureRecognizer.pointerUp(evt.x, evt.y, evt.timestampMs);
      this.activeGesturePath = [];
      this._gestureArrestedScroll = false;
    } else if (evt.type === 'pointerCancel') {
      this.gestureRecognizer.pointerCancel(evt.timestampMs);
      this.activeGesturePath = [];
      this._gestureArrestedScroll = false;
    } else if (evt.type === 'key') {
      this.focusManager.handleKeyDown(
        currentFocusedNode,
        {
          key: evt.key ?? '',
          shiftKey: evt.shiftKey,
          ctrlKey: evt.ctrlKey,
          metaKey: evt.metaKey,
          altKey: evt.altKey,
        },
        this.displayTimestampMs
      );
    } else if (evt.type === 'compositionupdate') {
      this.focusManager.handleCompositionUpdate(
        currentFocusedNode,
        evt.value,
        this.displayTimestampMs
      );
    } else if (evt.type === 'compositionend') {
      this.focusManager.handleCompositionEnd(
        currentFocusedNode,
        evt.value,
        this.displayTimestampMs
      );
    } else if (evt.type === 'selection') {
      if (currentFocusedNode && isFocusableNode(currentFocusedNode)) {
        const textLen =
          typeof currentFocusedNode.text === 'string' ? currentFocusedNode.text.length : 0;
        this.focusManager.setSelection(
          evt.selectionStart ?? 0,
          evt.selectionEnd ?? evt.selectionStart ?? 0,
          textLen
        );
        this.focusManager.caretVisible = true;
        this.focusManager.lastCaretResetMs = this.displayTimestampMs;
      }
    } else if (evt.type === 'blur') {
      this.focusManager.blur(currentFocusedNode);
    } else if (evt.type === 'text') {
      const targetId = evt.testID ?? this.focusedTestId;
      const target = this._findNode(this.scene, (n) => n.testID === targetId);
      if (target && typeof target.onChangeText === 'function') {
        const nextVal = typeof evt.value === 'string' ? evt.value : '';
        target.text = nextVal;
        target.onChangeText(nextVal);
        if (
          this.focusManager.focusedNodeKey &&
          findNodeKeyInTree(this.scene, target) === this.focusManager.focusedNodeKey
        ) {
          this.focusManager.setSelection(nextVal.length, nextVal.length, nextVal.length);
          this.focusManager.caretVisible = true;
          this.focusManager.lastCaretResetMs = this.displayTimestampMs;
        }
      }
    } else if (evt.type === 'scroll') {
      const target = evt.testID
        ? this._findNode(this.scene, (n) => n.testID === evt.testID)
        : hitTest(
            this.scene,
            evt.x ?? this.profile.width / 2,
            evt.y ?? this.profile.height / 2,
            true
          );
      if (target && typeof target.onScroll === 'function') {
        target.onScroll(evt.deltaY ?? 0);
      }
      if (target && typeof evt.velocityY === 'number' && evt.velocityY !== 0) {
        this._initScrollMomentum(target, evt.velocityY, (target.scrollOffset ?? 0) + (evt.deltaY ?? 0));
      }
    } else if (evt.type === 'scrollEnd') {
      const target = evt.testID
        ? this._findNode(this.scene, (n) => n.testID === evt.testID)
        : hitTest(
            this.scene,
            evt.x ?? this.profile.width / 2,
            evt.y ?? this.profile.height / 2,
            true
          );
      if (target) {
        this._initScrollMomentum(target, evt.velocityY ?? 0, target.scrollOffset ?? 0);
      }
    }
  }

  private _initScrollMomentum(target: LayoutNode, velocityY: number, initialOffset: number): void {
    const key = target.testID ?? '__default_scroll__';
    const maxScroll = target.scrollMetrics?.maxScrollY ?? 0;
    const viewportSize =
      target.scrollMetrics?.viewportHeight ?? target.modelRect?.height ?? this.profile.height;
    this.scrollStates.set(key, {
      offset: initialOffset,
      velocity: velocityY,
      minScroll: 0,
      maxScroll,
      viewportSize,
      settled: false,
      dragging: false,
    });
  }

  private _stepScrollMomentumStates(dtSec: number): void {
    for (const [key, prev] of this.scrollStates.entries()) {
      if (prev.settled) continue;
      const next = stepScrollMomentum(prev, dtSec, this.scrollPhysicsConfig);
      this.scrollStates.set(key, next);
      const delta = next.offset - prev.offset;
      if (delta !== 0 && this.scene) {
        const target = this._findNode(this.scene, (n) => (n.testID ?? '__default_scroll__') === key);
        if (target && typeof target.onScroll === 'function') {
          target.onScroll(delta);
        }
      }
    }
  }

  private _isScrollContainerNode(node: Pick<SceneNodeInput, 'type' | 'style' | 'onScroll'> & { scrollMetrics?: unknown }): boolean {
    return (
      node.type === 'ScrollView' ||
      node.style?.overflow === 'scroll' ||
      typeof node.onScroll === 'function' ||
      node.scrollMetrics != null
    );
  }

  private _arrestCoastingScrollAncestors(path: LayoutNode[]): boolean {
    let arrested = false;
    for (const node of path) {
      const key =
        node.testID ?? (this._isScrollContainerNode(node) ? '__default_scroll__' : undefined);
      if (!key) continue;
      const state = this.scrollStates.get(key);
      if (state && !state.settled && !state.dragging) {
        this.scrollStates.set(key, {
          ...state,
          velocity: 0,
          settled: true,
          dragging: false,
        });
        arrested = true;
      }
    }
    return arrested;
  }

  private _applyActiveScrollOverrides(node: SceneNodeInput): void {
    const key =
      node.testID ?? (this._isScrollContainerNode(node) ? '__default_scroll__' : undefined);
    if (key && this.scrollStates.has(key)) {
      const st = this.scrollStates.get(key)!;
      // Apply overscroll or physics-driven offset when unsettled, out of bounds,
      // or when the ScrollView is unmanaged (no onScroll callback updating scrollOffset).
      if (
        !st.settled ||
        st.offset < st.minScroll ||
        st.offset > st.maxScroll ||
        typeof node.onScroll !== 'function'
      ) {
        node.scrollOffset = st.offset;
      }
    }
    for (const child of node.children ?? []) {
      this._applyActiveScrollOverrides(child);
    }
  }

  private _findNodePath(root: LayoutNode | null, target: LayoutNode): LayoutNode[] {
    if (!root) return [];
    const path: LayoutNode[] = [];
    const dfs = (node: LayoutNode): boolean => {
      if (node === target) {
        path.push(node);
        return true;
      }
      for (const child of node.children ?? []) {
        if (dfs(child)) {
          path.push(node);
          return true;
        }
      }
      return false;
    };
    dfs(root);
    return path; // deepest-first (target at index 0)
  }

  private _handleVirtualKeyboardTap(
    path: LayoutNode[],
    currentFocusedNode: LayoutNode | null
  ): boolean {
    if (!path.some((n) => isVirtualKeyboardNodeTestId(n.testID))) {
      return false;
    }
    for (const node of path) {
      const action = resolveVirtualKeyboardKeyTap(node.testID, {
        shifted: this._keyboardShifted,
      });
      if (!action) continue;
      if (action.type === 'insertText') {
        this.focusManager.handleKeyDown(
          currentFocusedNode,
          { key: action.text },
          this.displayTimestampMs
        );
        if (this._keyboardShifted) {
          this._keyboardShifted = false;
        }
      } else if (action.type === 'backspace') {
        this.focusManager.handleKeyDown(
          currentFocusedNode,
          { key: 'Backspace' },
          this.displayTimestampMs
        );
      } else if (action.type === 'return') {
        this.focusManager.handleKeyDown(
          currentFocusedNode,
          { key: 'Enter' },
          this.displayTimestampMs
        );
      } else if (action.type === 'dismiss') {
        this.dismissKeyboard();
      } else if (action.type === 'shift') {
        this._keyboardShifted = !this._keyboardShifted;
      } else if (action.type === 'toggleMode') {
        this._keyboardMode = this._keyboardMode === 'letters' ? 'numbers' : 'letters';
      }
      this._syncKeyboardState();
      return true;
    }
    // Tapped inside keyboard backdrop without hitting a specific key: keep focus intact.
    return true;
  }

  private _handleRecognizedTap(evt: TapGestureEvent): void {
    if (!this.scene || this._gestureArrestedScroll) return;
    const currentFocusedNode = findNodeByFocusKey(
      this.scene,
      this.focusManager.focusedNodeKey
    );
    const deepest = this.activeGesturePath[0] ?? hitTest(this.scene, evt.x, evt.y, true);
    const path = this.activeGesturePath.length > 0
      ? this.activeGesturePath
      : deepest
        ? this._findNodePath(this.scene, deepest)
        : [];
    if (this._handleVirtualKeyboardTap(path, currentFocusedNode)) {
      return;
    }
    if (deepest && isFocusableNode(deepest)) {
      const nodeKey = findNodeKeyInTree(this.scene, deepest) ?? undefined;
      this.focusManager.focus(deepest, nodeKey, this.displayTimestampMs, currentFocusedNode);
    } else {
      this.focusManager.blur(currentFocusedNode);
    }
    this._syncKeyboardState();
    for (const node of this.activeGesturePath) {
      if (typeof node.onPress === 'function') {
        node.onPress({ x: evt.x, y: evt.y, frameNumber: this.frameNumber });
        break;
      }
    }
  }

  private _handleRecognizedLongPress(evt: LongPressGestureEvent): boolean {
    if (this._gestureArrestedScroll) return false;
    for (const node of this.activeGesturePath) {
      if (typeof node.onLongPress === 'function') {
        node.onLongPress(evt);
        return true;
      }
    }
    return false;
  }

  private _handleRecognizedPan(
    handlerName: 'onPanStart' | 'onPanMove' | 'onPanEnd',
    evt: PanGestureEvent
  ): void {
    for (const node of this.activeGesturePath) {
      const handler = node[handlerName];
      if (typeof handler === 'function') {
        handler(evt);
        break;
      }
    }
  }

  private _handleRecognizedSwipe(evt: SwipeGestureEvent): void {
    for (const node of this.activeGesturePath) {
      if (typeof node.onSwipe === 'function') {
        node.onSwipe(evt);
        break;
      }
    }
  }

  private _findNode(
    node: LayoutNode | null,
    predicate: (n: LayoutNode) => boolean
  ): LayoutNode | null {
    if (!node) return null;
    if (predicate(node)) return node;
    for (const child of node.children ?? []) {
      const found = this._findNode(child, predicate);
      if (found) return found;
    }
    return null;
  }

  private _stepPresentationAnimations(
    root: LayoutNode,
    prevScene: LayoutNode | null,
    dtSec: number,
    dtMs: number
  ): void {
    this._visitedTrackKeys.clear();
    this._trackPrevScene = prevScene;
    this._trackPrevIndex = null;
    this._applyPresentationSprings(root, dtSec, dtMs, 'root');
    this._trackPrevScene = null;
    this._trackPrevIndex = null;

    // Drop tracks of nodes that unmounted or stopped animating this frame.
    for (const tracks of [this.springs, this.timings] as Map<string, unknown>[]) {
      if (tracks.size === 0) continue;
      for (const key of tracks.keys()) {
        if (!this._visitedTrackKeys.has(key)) tracks.delete(key);
      }
    }
  }

  /**
   * Presentation value a newly animated node starts from: what the previous frame
   * showed for the same node key (so adding `spring` together with a new target
   * still animates), or the target itself on first mount.
   */
  private _previousPresentationValue(
    keyBase: string,
    prop: keyof PresentationTransform,
    fallback: number
  ): number {
    if (!this._trackPrevScene) return fallback;
    if (!this._trackPrevIndex) {
      const index = new Map<string, LayoutNode>();
      const visit = (node: LayoutNode, path: string): void => {
        index.set(String(node.testID ?? path), node);
        const children = node.children;
        if (!children) return;
        for (let i = 0; i < children.length; i++) visit(children[i]!, `${path}.${i}`);
      };
      visit(this._trackPrevScene, 'root');
      this._trackPrevIndex = index;
    }
    const prev = this._trackPrevIndex.get(keyBase)?.presentationTransform?.[prop];
    return typeof prev === 'number' && Number.isFinite(prev) ? prev : fallback;
  }

  private _applyPresentationSprings(
    node: LayoutNode,
    dtSec: number,
    dtMs: number,
    path: string
  ): void {
    if (node.spring || node.timing) {
      this._stepNodeTracks(node, String(node.testID ?? path), dtSec, dtMs);
    }

    const children = node.children;
    if (!children) return;
    for (let i = 0; i < children.length; i++) {
      this._applyPresentationSprings(children[i]!, dtSec, dtMs, `${path}.${i}`);
    }
  }

  private _stepNodeTracks(node: LayoutNode, keyBase: string, dtSec: number, dtMs: number): void {
    for (const prop of ANIMATABLE_PROPS) {
      const target = node.presentationTransform[prop];
      const trackKey = `${keyBase}:${prop}`;
      this._visitedTrackKeys.add(trackKey);

      if (node.spring) {
        const prev = this.springs.get(trackKey) ?? {
          value: this._previousPresentationValue(keyBase, prop, target),
          velocity: 0,
          settled: true,
        };
        const next = nativeStepSpring(
          prev,
          target,
          dtSec,
          node.spring === true ? undefined : node.spring
        );
        this.springs.set(trackKey, next);
        const rounded = Math.round(next.value * 1000) / 1000;
        node.presentationTransform[prop] =
          prop === 'opacity' ? Math.min(1, Math.max(0, rounded)) : rounded;
        // Keep timing state synchronized in case node switches animation modes
        this.timings.delete(trackKey);
        continue;
      }

      if (node.timing) {
        const cfg = node.timing === true ? {} : node.timing;
        const durationMs =
          typeof cfg.durationMs === 'number' && Number.isFinite(cfg.durationMs) && cfg.durationMs >= 0
            ? cfg.durationMs
            : DEFAULT_TIMING.durationMs;
        const delayMs =
          typeof cfg.delayMs === 'number' && Number.isFinite(cfg.delayMs) && cfg.delayMs >= 0
            ? cfg.delayMs
            : DEFAULT_TIMING.delayMs;
        const easing: TimingEasing = cfg.easing ?? DEFAULT_TIMING.easing;

        let track = this.timings.get(trackKey);
        if (!track) {
          track = {
            startValue: target,
            targetValue: target,
            currentValue: target,
            elapsedMs: durationMs + delayMs,
            durationMs,
            delayMs,
            easing,
            settled: true,
          };
        } else if (track.targetValue !== target) {
          track = {
            startValue: track.currentValue,
            targetValue: target,
            currentValue: track.currentValue,
            elapsedMs: 0,
            durationMs,
            delayMs,
            easing,
            settled: false,
          };
        }

        if (!track.settled) {
          track.elapsedMs += Math.max(0, dtMs);
          if (track.elapsedMs <= track.delayMs) {
            track.currentValue = track.startValue;
          } else if (track.durationMs <= 0) {
            track.currentValue = track.targetValue;
            track.settled = true;
          } else {
            const rawT = Math.min(1, (track.elapsedMs - track.delayMs) / track.durationMs);
            const eased = applyTimingEasing(rawT, track.easing);
            track.currentValue =
              rawT >= 1
                ? track.targetValue
                : track.startValue + (track.targetValue - track.startValue) * eased;
            track.settled = rawT >= 1;
          }
        }

        this.timings.set(trackKey, track);
        this.springs.set(trackKey, { value: track.currentValue, velocity: 0, settled: track.settled });
        const rounded = Math.round(track.currentValue * 1000) / 1000;
        node.presentationTransform[prop] =
          prop === 'opacity' ? Math.min(1, Math.max(0, rounded)) : rounded;
      }
    }
  }

  /**
   * Produces a fast deterministic FNV-1a hash of the current presentation scene so CI
   * can verify frame-for-frame reproducibility. Fields are streamed into the hash
   * directly (no per-frame JSON serialization of the tree).
   */
  computeSceneHash(): string {
    const hasher = this._sceneHasher;
    hasher.reset();
    hasher.node(this.scene);
    return hasher.digest();
  }
}
