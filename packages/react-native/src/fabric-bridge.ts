/**
 * @openpeach/react-native — Fabric UIManager, Yoga ShadowTree & TurboModule Bridge
 *
 * Wires `createWasmJsiHostImports` (`packages/core/src/native-package-builder.ts`),
 * Yoga `ShadowTree` layout (`computeLayout` + `SafeAreaView` inset propagation),
 * `FabricEventEmitter` synthetic event dispatch, and `SceneCommitApplier` /
 * `native/compositor/` OPCM emission so upstream `ReactFabric` (or its vendored
 * `react-reconciler` fallback) speaks the exact `nativeFabricUIManager` ABI.
 *
 * Routes React Native apps through the unified Fabric framework pipeline.
 */

import {
  createWasmJsiHostImports,
  type WasmJsiExports,
  type WasmJsiHostBridge,
} from '../../core/src/native-package-builder.ts';
import {
  SceneCommitApplier,
  type ResolvedImage,
  type SceneInputOptions,
} from '../../core/src/scene-commit.ts';
import {
  encodeCommit,
  encodeLinearGradient,
  encodeSemantics,
  OP_CONTENT,
  OP_CORNER_CURVE,
  OP_FIELD,
  OP_GRAVITY,
  OP_IMAGE_RENDERING,
  OP_KIND,
  OP_LINE_BREAK,
  OP_ROLE,
  OP_TEXT_ALIGN,
  OP_VT,
  type CommitOp,
  type CommitText,
  type LayerFieldValue,
  type Rgba,
} from '../../core/src/scene-commit-format.ts';
import {
  computeLayout,
  type LayoutNode,
  type SceneNodeInput,
} from '../../core/src/scene.ts';
import {
  resolveNavigationHeaderMetrics,
  type NavigationHeaderPresentation,
} from '../../core/src/ios-chrome.ts';
import type {
  DevicePresetId,
  ReferenceDeviceId,
} from '../../core/src/device-presets.ts';
import { applyReactNativeFlexLayout } from './rn-flex-layout.ts';

// ============================================================================
// Pipeline Routing (Unified Fabric Framework Pipeline)
// ============================================================================

export type ReactNativePipeline = 'framework';

export interface ResolveReactNativePipelineOptions {
  /** Optional explicit pipeline (`'framework'`). */
  explicitPipeline?: ReactNativePipeline;
  /** Optional environment map (defaults to `process.env`). */
  env?: Record<string, string | undefined>;
  /** Whether a compiled framework/Fabric runtime is available for the project. */
  hasFabricRuntime?: boolean;
}

/**
 * Resolves the clean-room Fabric framework pipeline for React Native apps.
 * Never branches on app names.
 */
export function resolveReactNativePipeline(
  options: ResolveReactNativePipelineOptions = {},
): { pipeline: ReactNativePipeline; reason: string } {
  if (options.explicitPipeline === 'framework') {
    return {
      pipeline: 'framework',
      reason: 'explicit:framework',
    };
  }

  if (options.hasFabricRuntime) {
    return { pipeline: 'framework', reason: 'capability:fabric-runtime' };
  }

  return { pipeline: 'framework', reason: 'default:framework' };
}

// ============================================================================
// Supported Fabric Component Views
// ============================================================================

export const SUPPORTED_FABRIC_COMPONENT_VIEWS = [
  // Core React Native Fabric views
  'View',
  'Text',
  'RawText',
  'Image',
  'ScrollView',
  'TextInput',
  'Switch',
  'ActivityIndicator',
  'ModalHostView',
  // Safe Area & React Navigation Screens
  'SafeAreaProvider',
  'SafeAreaView',
  'RNSScreenStack',
  'RNSScreen',
  'RNSScreenStackHeaderConfig',
  // Gesture Handler
  'RNGestureHandlerRootView',
  // react-native-svg
  'RNSVGSvgView',
  'RNSVGPath',
  'RNSVGGroup',
  'RNSVGCircle',
  'RNSVGRect',
  'RNSVGText',
  // Expo native views
  'ExpoImage',
  'ExpoLinearGradient',
  'ExpoBlurView',
  // Canonical RCT / RNC Fabric component view names
  'RCTViewComponentView',
  'RCTParagraphComponentView',
  'RCTScrollViewComponentView',
  'RCTImageComponentView',
  'RCTTextInputComponentView',
  'RCTRootComponentView',
  'RNCSafeAreaView',
] as const;

export type FabricComponentViewName = (typeof SUPPORTED_FABRIC_COMPONENT_VIEWS)[number];

const SUPPORTED_FABRIC_VIEW_SET: ReadonlySet<string> = new Set(SUPPORTED_FABRIC_COMPONENT_VIEWS);

const FABRIC_VIEW_ALIAS_MAP: Readonly<Record<string, FabricComponentViewName>> = {
  // Core React Native Fabric views (identity mappings)
  View: 'View',
  Text: 'Text',
  RawText: 'RawText',
  Image: 'Image',
  ScrollView: 'ScrollView',
  TextInput: 'TextInput',
  Switch: 'Switch',
  ActivityIndicator: 'ActivityIndicator',
  ModalHostView: 'ModalHostView',
  SafeAreaProvider: 'SafeAreaProvider',
  SafeAreaView: 'SafeAreaView',
  RNSScreenStack: 'RNSScreenStack',
  RNSScreen: 'RNSScreen',
  RNSScreenStackHeaderConfig: 'RNSScreenStackHeaderConfig',
  RNGestureHandlerRootView: 'RNGestureHandlerRootView',
  RNSVGSvgView: 'RNSVGSvgView',
  RNSVGPath: 'RNSVGPath',
  RNSVGGroup: 'RNSVGGroup',
  RNSVGCircle: 'RNSVGCircle',
  RNSVGRect: 'RNSVGRect',
  RNSVGText: 'RNSVGText',
  ExpoImage: 'ExpoImage',
  ExpoLinearGradient: 'ExpoLinearGradient',
  ExpoBlurView: 'ExpoBlurView',

  // Canonical RCT / RNC Fabric component views & upstream aliases
  RCTViewComponentView: 'RCTViewComponentView',
  RCTView: 'RCTViewComponentView',

  RCTParagraphComponentView: 'RCTParagraphComponentView',
  RCTText: 'RCTParagraphComponentView',
  RCTRawText: 'RCTParagraphComponentView',
  RCTVirtualText: 'RCTParagraphComponentView',
  Paragraph: 'RCTParagraphComponentView',

  RCTScrollViewComponentView: 'RCTScrollViewComponentView',
  RCTScrollView: 'RCTScrollViewComponentView',

  RCTImageComponentView: 'RCTImageComponentView',
  RCTImageView: 'RCTImageComponentView',

  RCTTextInputComponentView: 'RCTTextInputComponentView',
  RCTSinglelineTextInputView: 'RCTTextInputComponentView',
  RCTMultilineTextInputView: 'RCTTextInputComponentView',

  RCTRootComponentView: 'RCTRootComponentView',
  RootView: 'RCTRootComponentView',

  RNCSafeAreaView: 'RNCSafeAreaView',
  RNCSafeAreaProvider: 'SafeAreaProvider',

  RCTSwitch: 'Switch',
  RCTSwitchComponentView: 'Switch',
  RCTActivityIndicatorView: 'ActivityIndicator',
  RCTActivityIndicatorViewComponentView: 'ActivityIndicator',
  RCTModalHostView: 'ModalHostView',
  RCTModalHostViewComponentView: 'ModalHostView',
  Modal: 'ModalHostView',
  ExpoImageView: 'ExpoImage',
};

/** Returns true if `viewName` is a registered Fabric view descriptor or known alias. */
export function isSupportedFabricComponentView(viewName: string): boolean {
  return SUPPORTED_FABRIC_VIEW_SET.has(viewName) || viewName in FABRIC_VIEW_ALIAS_MAP;
}

/** Maps a React Native / Fabric view name or alias to a canonical Fabric component view. */
export function resolveFabricComponentView(viewName: string): FabricComponentViewName {
  return FABRIC_VIEW_ALIAS_MAP[viewName] ?? 'RCTViewComponentView';
}

function isParagraphView(componentView: FabricComponentViewName): boolean {
  return (
    componentView === 'RCTParagraphComponentView' ||
    componentView === 'Text' ||
    componentView === 'RawText' ||
    componentView === 'RNSVGText'
  );
}

function isImageView(componentView: FabricComponentViewName): boolean {
  return (
    componentView === 'RCTImageComponentView' ||
    componentView === 'Image' ||
    componentView === 'ExpoImage'
  );
}

function isScrollView(componentView: FabricComponentViewName): boolean {
  return componentView === 'RCTScrollViewComponentView' || componentView === 'ScrollView';
}

function isTextInputView(componentView: FabricComponentViewName): boolean {
  return componentView === 'RCTTextInputComponentView' || componentView === 'TextInput';
}

function isSafeAreaView(componentView: FabricComponentViewName): boolean {
  return componentView === 'RNCSafeAreaView' || componentView === 'SafeAreaView';
}

// ============================================================================
// Fabric ShadowNode, Layout Metrics, Event Emitter & TurboModule Types
// ============================================================================

export interface FabricNodeHandle {
  readonly reactTag: number;
  readonly viewName: string;
  readonly componentView: FabricComponentViewName;
  readonly rootTag: number;
  readonly props: Record<string, unknown>;
  readonly eventTarget: unknown;
  readonly children: FabricNodeHandle[];
  /** @internal Precomputed pointerEvents value for zero-alloc hitTest. */
  _pointerEvents?: FabricPointerEvents;
  /** @internal Bumped on in-place imperative mutations (e.g. setNativeProps). */
  _mutationVersion?: number;
}

export interface FabricChildSet {
  readonly rootTag: number;
  readonly children: FabricNodeHandle[];
}

export interface FabricLayoutMetrics {
  /** Frame X relative to parent shadow node (points). */
  readonly x: number;
  /** Frame Y relative to parent shadow node (points). */
  readonly y: number;
  /** Computed Yoga layout width (points). */
  readonly width: number;
  /** Computed Yoga layout height (points). */
  readonly height: number;
  /** Absolute window/root X coordinate (points). */
  readonly pageX: number;
  /** Absolute window/root Y coordinate (points). */
  readonly pageY: number;
}

export interface FabricCommandRecord {
  readonly reactTag: number;
  readonly viewName: string;
  readonly commandName: string;
  readonly args: unknown[];
}

export interface FabricJSResponderState {
  readonly reactTag: number;
  readonly blockNativeResponder: boolean;
}

export type FabricEventHandler = (
  eventTarget: unknown,
  type: string,
  payload?: unknown,
) => void;

export type FabricMeasureCallback = (
  x: number,
  y: number,
  width: number,
  height: number,
  pageX: number,
  pageY: number,
) => void;

export type FabricMeasureInWindowCallback = (
  x: number,
  y: number,
  width: number,
  height: number,
) => void;

export type FabricMeasureLayoutOnSuccess = (
  left: number,
  top: number,
  width: number,
  height: number,
) => void;

export type FabricMeasureLayoutOnFail = () => void;

/**
 * Complete `nativeFabricUIManager` host method table matching upstream
 * `react-native/Libraries/Renderer/implementations/ReactFabric-prod.js`.
 */
export interface NativeFabricUIManager {
  createNode: (
    reactTag: number,
    viewName: string,
    rootTag: number,
    props?: Record<string, unknown> | null,
    eventTarget?: unknown,
  ) => FabricNodeHandle;
  cloneNode: (node: FabricNodeHandle) => FabricNodeHandle;
  cloneNodeWithNewChildren: (node: FabricNodeHandle) => FabricNodeHandle;
  cloneNodeWithNewProps: (
    node: FabricNodeHandle,
    newProps?: Record<string, unknown> | null,
  ) => FabricNodeHandle;
  cloneNodeWithNewChildrenAndProps: (
    node: FabricNodeHandle,
    newProps?: Record<string, unknown> | null,
  ) => FabricNodeHandle;
  appendChild: (parentNode: FabricNodeHandle, childNode: FabricNodeHandle) => void;
  createChildSet: (rootTag: number) => FabricChildSet;
  appendChildToSet: (childSet: FabricChildSet, childNode: FabricNodeHandle) => void;
  completeRoot: (rootTag: number, newChildSet: FabricChildSet | FabricNodeHandle[]) => void;
  registerEventHandler: (handler: FabricEventHandler) => void;
  dispatchCommand: (
    nodeOrTag: FabricNodeHandle | number | null | undefined,
    commandName: string,
    args?: unknown[],
  ) => void;
  measure: (
    nodeOrTag: FabricNodeHandle | number | null | undefined,
    callback: FabricMeasureCallback,
  ) => void;
  measureInWindow: (
    nodeOrTag: FabricNodeHandle | number | null | undefined,
    callback: FabricMeasureInWindowCallback,
  ) => void;
  measureLayout: (
    nodeOrTag: FabricNodeHandle | number | null | undefined,
    relativeToNodeOrTag: FabricNodeHandle | number | null | undefined,
    onFail?: FabricMeasureLayoutOnFail | null,
    onSuccess?: FabricMeasureLayoutOnSuccess | null,
  ) => void;
  setJSResponder: (
    nodeOrTag: FabricNodeHandle | number | null | undefined,
    blockNativeResponder?: boolean,
  ) => void;
  setIsJSResponder: (
    nodeOrTag: FabricNodeHandle | number | null | undefined,
    isJSResponder: boolean,
    blockNativeResponder?: boolean,
  ) => void;
  clearJSResponder: () => void;
  findShadowNodeByTag_DEPRECATED: (reactTag: number) => FabricNodeHandle | null;
  sendAccessibilityEvent: (
    nodeOrTag: FabricNodeHandle | number | null | undefined,
    eventType: string,
  ) => void;
  unstable_DiscreteEventPriority: number;
  unstable_getCurrentEventPriority: () => number;
}

export type FabricPointerEvents = 'auto' | 'none' | 'box-none' | 'box-only';

export interface FabricHitTestOptions {
  /** Host clock time in seconds for evaluating `CALayer.presentation()` animated values (default: 0). */
  time?: number;
  /** Optional explicit Fabric root surface tag to hit-test (defaults to active root). */
  rootTag?: number;
}

export interface FabricHitTestResult {
  readonly reactTag: number;
  readonly layerId: number;
  readonly viewName: string;
  readonly componentView: FabricComponentViewName;
  /** Fabric `instanceHandle` / `eventTarget` registered on `createNode`. */
  readonly instanceHandle: unknown;
  /** Window / root coordinates of the hit point (points). */
  readonly pageX: number;
  readonly pageY: number;
  /** Local coordinates within the hit layer's visual bounds (points). */
  readonly locationX: number;
  readonly locationY: number;
  /** Axis-aligned presentation frame of the hit layer in root coordinates at `time`. */
  readonly frame: { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
  /** Ancestor chain of `reactTag`s from the deepest hit target up to the root (inclusive). */
  readonly ancestorTags: readonly number[];
}

export type FabricTouchPhase = 'start' | 'move' | 'end' | 'cancel';

export interface FabricTouchEventOptions extends FabricHitTestOptions {
  /** Touch pointer identifier (default: 1). */
  identifier?: number;
  /** Event timestamp in milliseconds (default: Date.now()). */
  timestamp?: number;
}

export interface FabricScrollEventOptions extends FabricHitTestOptions {
  /** Event timestamp in milliseconds (default: Date.now()). */
  timestamp?: number;
}

export interface FabricTextInputEventOptions extends FabricHitTestOptions {
  /** Optional Fabric eventCount increment (auto-incremented if omitted). */
  eventCount?: number;
}

export interface FabricDispatchedEventResult {
  readonly hit: FabricHitTestResult;
  readonly targetTag: number;
  readonly instanceHandle: unknown;
  readonly eventType: string;
  readonly dispatched: boolean;
  readonly dispatchedEvents: readonly string[];
  readonly payload: unknown;
}

/**
 * Event emitter bridging native / compositor events back into `ReactFabric`'s
 * registered `nativeFabricUIManager.registerEventHandler` callback.
 */
export interface FabricEventEmitter {
  /** Dispatch a synthetic event directly to a Fabric event target. */
  dispatchEvent: (eventTarget: unknown, type: string, payload?: unknown) => boolean;
  /** Resolve a mounted `reactTag` to its `eventTarget` and dispatch a synthetic event. */
  receiveEvent: (reactTag: number, topLevelType: string, payload?: unknown) => boolean;
  /** Hit-test the live compositor/UIKit layer tree (presentation bounds + pointerEvents). */
  hitTest: (x: number, y: number, options?: FabricHitTestOptions) => FabricHitTestResult | null;
  /** Hit-test `(x, y)` and dispatch a top-level event back through `FabricEventEmitter`. */
  dispatchEventByHitTest: (
    x: number,
    y: number,
    topLevelType: string,
    payload?: unknown,
    options?: FabricHitTestOptions,
  ) => FabricDispatchedEventResult | null;
  /** Returns true when a ReactFabric event handler is currently registered. */
  hasHandler: () => boolean;
}

/** Structural interface for `NativeCompositorSession` (`packages/core/src/compositor-ffi.ts`). */
export interface FabricCompositorSink {
  commitAndRender: (
    commitBuf: Uint8Array,
    frameTimeSec?: number,
    flags?: number,
    throwOnError?: boolean,
  ) => number;
}

export interface FabricBridgeOptions {
  /** Target global object onto which Fabric globals are installed (defaults to a fresh object). */
  globalObject?: Record<string, unknown>;
  /** Optional device preset or reference device ID for iOS 27.2 chrome/navigation bar geometry. */
  deviceId?: DevicePresetId | ReferenceDeviceId;
  /** Viewport dimensions for auto-created root surfaces (defaults to 393 x 852). */
  viewport?: { width: number; height: number; scale?: number };
  /** Safe area insets exposed to RNCSafeAreaView and RNCSafeAreaContext. */
  safeAreaInsets?: { top: number; right: number; bottom: number; left: number };
  /** Optional custom TurboModules to pre-register. */
  turboModules?: Record<string, Record<string, unknown>>;
  /** Optional custom image resolver fallback. */
  resolveImage?: (imageId: number) => ResolvedImage | null | undefined;
  /** Optional native C++ Skia compositor (`native/compositor/`) to receive OPCM commits directly. */
  compositor?: FabricCompositorSink;
  /** Optional callback invoked with every emitted binary OPCM commit buffer. */
  onCommit?: (commitBytes: Uint8Array, sequence: number) => void;
  /** Optional command listener invoked on `nativeFabricUIManager.dispatchCommand`. */
  onCommand?: (record: FabricCommandRecord) => void;
}

export interface FabricBridgeStats {
  commitCount: number;
  sequence: number;
  layerCount: number;
  mountedTags: number;
  trackedTagCount: number;
  mountedViewTypes: Record<string, number>;
  jsResponderTag: number | null;
  dispatchedCommandCount: number;
  handleStats: ReturnType<WasmJsiHostBridge['getHandleStats']>;
}

export type FabricWasmExports = WasmJsiExports & {
  _initialize?: () => void;
  openpeach_scene_commit?: (...args: number[]) => number;
  openpeach_scene_commit_ptr?: () => number;
  openpeach_scene_commit_len?: () => number;
};

export interface LoadedFabricWasmModule {
  readonly instance: WebAssembly.Instance;
  readonly exports: FabricWasmExports;
  readonly initResult: number | null;
  /**
   * Invokes the wasm module's `openpeach_scene_commit` export, copies the binary
   * `OP_COMMIT` buffer from wasm linear memory, applies it to `SceneCommitApplier`,
   * and returns the raw commit bytes.
   */
  commitFromWasm: (...args: number[]) => Uint8Array;
}

export interface FabricBridge {
  readonly applier: SceneCommitApplier;
  readonly jsiBridge: WasmJsiHostBridge;
  readonly globalObject: Record<string, unknown>;
  readonly nativeFabricUIManager: NativeFabricUIManager;
  readonly eventEmitter: FabricEventEmitter;
  readonly turboModuleProxy: (name: string) => Record<string, unknown> | null;
  registerTurboModule: (name: string, mod: Record<string, unknown>) => void;
  bindWasmInstance: (instance: WebAssembly.Instance) => void;
  loadWasmModule: (
    wasmBytes: Uint8Array | ArrayBuffer,
    options?: { callInit?: boolean; extraImports?: WebAssembly.Imports },
  ) => Promise<LoadedFabricWasmModule>;
  dispatchEvent: (eventTarget: unknown, type: string, payload?: unknown) => boolean;
  dispatchEventByTag: (reactTag: number, type: string, payload?: unknown) => boolean;
  hitTest: (x: number, y: number, options?: FabricHitTestOptions) => FabricHitTestResult | null;
  dispatchTouchAt: (
    phase: FabricTouchPhase,
    x: number,
    y: number,
    options?: FabricTouchEventOptions,
  ) => FabricDispatchedEventResult | null;
  dispatchTapAt: (
    x: number,
    y: number,
    options?: FabricTouchEventOptions,
  ) => FabricDispatchedEventResult | null;
  dispatchScrollAt: (
    x: number,
    y: number,
    offset: { x: number; y: number },
    options?: FabricScrollEventOptions,
  ) => FabricDispatchedEventResult | null;
  dispatchTextInputAt: (
    x: number,
    y: number,
    text: string,
    options?: FabricTextInputEventOptions,
  ) => FabricDispatchedEventResult | null;
  toSceneInput: (options?: SceneInputOptions) => SceneNodeInput | null;
  getLastCommitBytes: () => Uint8Array | null;
  getLayerIdForTag: (reactTag: number) => number | undefined;
  getRootLayerIdForRootTag: (rootTag: number) => number | undefined;
  getLayoutMetricsForTag: (reactTag: number) => FabricLayoutMetrics | null;
  getJSResponder: () => FabricJSResponderState | null;
  getDispatchedCommands: () => readonly FabricCommandRecord[];
  getTrackedTagCount: () => number;
  commitAnimationOps: (ops: CommitOp[]) => Uint8Array;
  getStats: () => FabricBridgeStats;
  reset: () => void;
}

// ============================================================================
// Prop -> Yoga ShadowTree & Binary Commit Field Helpers
// ============================================================================

const NAMED_COLORS: Readonly<Record<string, Rgba>> = {
  transparent: [0, 0, 0, 0],
  black: [0, 0, 0, 1],
  white: [1, 1, 1, 1],
  red: [1, 0, 0, 1],
  green: [0, 128 / 255, 0, 1],
  blue: [0, 0, 1, 1],
  gray: [128 / 255, 128 / 255, 128 / 255, 1],
  grey: [128 / 255, 128 / 255, 128 / 255, 1],
  yellow: [1, 1, 0, 1],
  orange: [1, 165 / 255, 0, 1],
  purple: [128 / 255, 0, 128 / 255, 1],
};

function parseRgbaColor(raw: unknown): Rgba | null {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    // Packed ARGB 0xAARRGGBB (RN processColor convention)
    const u = raw >>> 0;
    const a = ((u >>> 24) & 0xff) / 255;
    const r = ((u >>> 16) & 0xff) / 255;
    const g = ((u >>> 8) & 0xff) / 255;
    const b = (u & 0xff) / 255;
    return [r, g, b, a];
  }
  if (typeof raw !== 'string') return null;
  const s = raw.trim().toLowerCase();
  if (!s) return null;
  if (s in NAMED_COLORS) return NAMED_COLORS[s]!;

  if (s.startsWith('#')) {
    const hex = s.slice(1);
    if (hex.length === 3 || hex.length === 4) {
      const r = parseInt(hex[0]! + hex[0]!, 16) / 255;
      const g = parseInt(hex[1]! + hex[1]!, 16) / 255;
      const b = parseInt(hex[2]! + hex[2]!, 16) / 255;
      const a = hex.length === 4 ? parseInt(hex[3]! + hex[3]!, 16) / 255 : 1;
      if ([r, g, b, a].every((v) => !Number.isNaN(v))) return [r, g, b, a];
    }
    if (hex.length === 6 || hex.length === 8) {
      const r = parseInt(hex.slice(0, 2), 16) / 255;
      const g = parseInt(hex.slice(2, 4), 16) / 255;
      const b = parseInt(hex.slice(4, 6), 16) / 255;
      const a = hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1;
      if ([r, g, b, a].every((v) => !Number.isNaN(v))) return [r, g, b, a];
    }
    return null;
  }

  const rgbaMatch = s.match(
    /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/,
  );
  if (rgbaMatch) {
    const r = Math.max(0, Math.min(255, Number(rgbaMatch[1]))) / 255;
    const g = Math.max(0, Math.min(255, Number(rgbaMatch[2]))) / 255;
    const b = Math.max(0, Math.min(255, Number(rgbaMatch[3]))) / 255;
    const a = rgbaMatch[4] !== undefined ? Math.max(0, Math.min(1, Number(rgbaMatch[4]))) : 1;
    if ([r, g, b, a].every(Number.isFinite)) return [r, g, b, a];
  }

  return null;
}

function flattenStyle(rawStyle: unknown): Record<string, unknown> {
  if (!rawStyle) return {};
  if (typeof rawStyle === 'function') {
    try {
      return flattenStyle((rawStyle as (state: { pressed: boolean }) => unknown)({ pressed: false }));
    } catch {
      return {};
    }
  }
  if (Array.isArray(rawStyle)) {
    const merged: Record<string, unknown> = {};
    for (const item of rawStyle) {
      Object.assign(merged, flattenStyle(item));
    }
    return merged;
  }
  if (typeof rawStyle === 'object') {
    return { ...(rawStyle as Record<string, unknown>) };
  }
  return {};
}

function numOr(val: unknown, fallback: number): number {
  return typeof val === 'number' && Number.isFinite(val) ? val : fallback;
}

function mapFontWeightToUiKit(weight: unknown): number {
  if (typeof weight === 'number') {
    if (weight <= 150) return -0.8;
    if (weight <= 250) return -0.6;
    if (weight <= 350) return -0.4;
    if (weight <= 450) return 0;
    if (weight <= 550) return 0.23;
    if (weight <= 650) return 0.3;
    if (weight <= 750) return 0.4;
    if (weight <= 850) return 0.56;
    return 0.62;
  }
  if (typeof weight === 'string') {
    const w = weight.trim().toLowerCase();
    if (w === 'bold' || w === '700') return 0.4;
    if (w === 'semibold' || w === '600') return 0.3;
    if (w === 'medium' || w === '500') return 0.23;
    if (w === 'heavy' || w === '800') return 0.56;
    if (w === 'black' || w === '900') return 0.62;
    if (w === 'light' || w === '300') return -0.4;
    if (w === 'thin' || w === '200') return -0.6;
    if (w === 'ultralight' || w === '100') return -0.8;
  }
  return 0;
}

function mapTextAlign(align: unknown): number {
  switch (align) {
    case 'left':
      return OP_TEXT_ALIGN.LEFT;
    case 'center':
      return OP_TEXT_ALIGN.CENTER;
    case 'right':
      return OP_TEXT_ALIGN.RIGHT;
    case 'justify':
      return OP_TEXT_ALIGN.JUSTIFIED;
    default:
      return OP_TEXT_ALIGN.NATURAL;
  }
}

function mapResizeModeToGravity(mode: unknown): number {
  switch (mode) {
    case 'contain':
      return OP_GRAVITY.RESIZE_ASPECT;
    case 'cover':
      return OP_GRAVITY.RESIZE_ASPECT_FILL;
    case 'center':
      return OP_GRAVITY.CENTER;
    case 'stretch':
    default:
      return OP_GRAVITY.RESIZE;
  }
}

function extractImageSourceUri(props: Record<string, unknown>): string | null {
  const source = props.source ?? props.src;
  if (typeof source === 'string' && source.length > 0) return source;
  if (Array.isArray(source)) {
    for (const entry of source) {
      if (
        entry &&
        typeof entry === 'object' &&
        typeof (entry as { uri?: unknown }).uri === 'string'
      ) {
        return (entry as { uri: string }).uri;
      }
    }
  }
  if (source && typeof source === 'object') {
    const uri = (source as { uri?: unknown }).uri;
    if (typeof uri === 'string' && uri.length > 0) return uri;
  }
  return null;
}

function collectNestedText(node: FabricNodeHandle): string {
  if (typeof node.props.text === 'string') return node.props.text;
  if (typeof node.props.children === 'string') return node.props.children;
  if (typeof node.props.children === 'number') return String(node.props.children);
  let out = '';
  for (const child of node.children) {
    if (
      child.viewName === 'RCTRawText' ||
      child.viewName === 'RawText' ||
      child.viewName === 'RCTVirtualText' ||
      isParagraphView(child.componentView)
    ) {
      out += collectNestedText(child);
    }
  }
  return out;
}

function extractTextValue(
  node: FabricNodeHandle,
  props: Record<string, unknown>,
  componentView: FabricComponentViewName,
): string | null {
  if (isTextInputView(componentView)) {
    if (props.__preferPlaceholder === true && typeof props.placeholder === 'string') {
      return props.placeholder;
    }
    if (typeof props.text === 'string' && props.text.length > 0) return props.text;
    if (typeof props.value === 'string' && props.value.length > 0) return props.value;
    if (typeof props.value === 'number' && props.value !== 0) return String(props.value);
    if (typeof props.defaultValue === 'string' && props.defaultValue.length > 0) {
      return props.defaultValue;
    }
    if (typeof props.placeholder === 'string') return props.placeholder;
    return '';
  }
  if (typeof props.text === 'string') return props.text;
  if (componentView === 'RNSScreenStackHeaderConfig' && typeof props.title === 'string') {
    return props.title;
  }
  if (typeof props.children === 'string') return props.children;
  if (typeof props.children === 'number') return String(props.children);
  if (isParagraphView(componentView) && node.children.length > 0) {
    return collectNestedText(node);
  }
  return null;
}

function isFoldableRawTextChild(child: FabricNodeHandle): boolean {
  return (
    child.viewName === 'RCTRawText' ||
    child.viewName === 'RawText' ||
    child.viewName === 'RCTVirtualText' ||
    isParagraphView(child.componentView)
  );
}

function layerKindForView(componentView: FabricComponentViewName): number {
  if (componentView === 'RCTRootComponentView') return OP_KIND.ROOT;
  if (
    isParagraphView(componentView) ||
    isTextInputView(componentView) ||
    componentView === 'RNSScreenStackHeaderConfig'
  ) {
    return OP_KIND.TEXT;
  }
  if (isImageView(componentView)) return OP_KIND.IMAGE;
  return OP_KIND.LAYER;
}

function sceneNodeTypeForView(componentView: FabricComponentViewName): string {
  if (isParagraphView(componentView) || componentView === 'RNSScreenStackHeaderConfig') {
    return 'Text';
  }
  if (isTextInputView(componentView)) return 'TextInput';
  if (isImageView(componentView)) return 'Image';
  if (isScrollView(componentView)) return 'ScrollView';
  return 'View';
}

const IDENTITY_TRANSFORM_3D: readonly number[] = [
  1, 0, 0, 0,
  0, 1, 0, 0,
  0, 0, 1, 0,
  0, 0, 0, 1,
];

function parseAngleRad(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().toLowerCase();
  if (trimmed.endsWith('deg')) {
    const deg = Number(trimmed.slice(0, -3));
    return Number.isFinite(deg) ? (deg * Math.PI) / 180 : null;
  }
  if (trimmed.endsWith('rad')) {
    const rad = Number(trimmed.slice(0, -3));
    return Number.isFinite(rad) ? rad : null;
  }
  const n = Number(trimmed);
  return Number.isFinite(n) ? n : null;
}

/** Row-vector CATransform3D multiplication: `a` applied first, then `b` (`v * (a * b)`). */
function concatTransform3D(a: readonly number[], b: readonly number[]): number[] {
  const out = new Array<number>(16).fill(0);
  for (let r = 0; r < 4; r++) {
    const r4 = r * 4;
    for (let c = 0; c < 4; c++) {
      out[r4 + c] =
        a[r4]! * b[c]! +
        a[r4 + 1]! * b[4 + c]! +
        a[r4 + 2]! * b[8 + c]! +
        a[r4 + 3]! * b[12 + c]!;
    }
  }
  return out;
}

/**
 * Converts a React Native `style.transform` array (or 16-element matrix) into a
 * row-vector `CATransform3D` compatible with `OP_FIELD.TRANSFORM` (`SceneCommitApplier`).
 */
function parseRNTransformToCATransform3D(rawTransform: unknown): number[] | null {
  if (!rawTransform) return null;
  if (Array.isArray(rawTransform) && rawTransform.length === 16 && rawTransform.every((n) => typeof n === 'number' && Number.isFinite(n))) {
    return rawTransform.slice() as number[];
  }
  if (!Array.isArray(rawTransform) || rawTransform.length === 0) return null;

  // CSS/RN transform arrays apply right-to-left: [T1, T2] applies T2 first, then T1.
  // In row-vector convention, (v * M_T2) * M_T1 = v * (M_T2 * M_T1).
  let acc = IDENTITY_TRANSFORM_3D.slice();
  let applied = false;

  for (let i = rawTransform.length - 1; i >= 0; i--) {
    const entry = rawTransform[i];
    if (!entry || typeof entry !== 'object') continue;
    const obj = entry as Record<string, unknown>;
    const m = IDENTITY_TRANSFORM_3D.slice();
    let matched = false;

    if (typeof obj.translateX === 'number' && Number.isFinite(obj.translateX)) {
      m[12] = obj.translateX;
      matched = true;
    } else if (typeof obj.translateY === 'number' && Number.isFinite(obj.translateY)) {
      m[13] = obj.translateY;
      matched = true;
    } else if (typeof obj.scale === 'number' && Number.isFinite(obj.scale)) {
      m[0] = obj.scale;
      m[5] = obj.scale;
      matched = true;
    } else if (typeof obj.scaleX === 'number' && Number.isFinite(obj.scaleX)) {
      m[0] = obj.scaleX;
      matched = true;
    } else if (typeof obj.scaleY === 'number' && Number.isFinite(obj.scaleY)) {
      m[5] = obj.scaleY;
      matched = true;
    } else if (obj.rotate !== undefined || obj.rotateZ !== undefined) {
      const rad = parseAngleRad(obj.rotate ?? obj.rotateZ);
      if (rad !== null) {
        const c = Math.cos(rad);
        const s = Math.sin(rad);
        m[0] = c;
        m[1] = s;
        m[4] = -s;
        m[5] = c;
        matched = true;
      }
    } else if (obj.skewX !== undefined) {
      const rad = parseAngleRad(obj.skewX);
      if (rad !== null) {
        m[4] = Math.tan(rad);
        matched = true;
      }
    } else if (obj.skewY !== undefined) {
      const rad = parseAngleRad(obj.skewY);
      if (rad !== null) {
        m[1] = Math.tan(rad);
        matched = true;
      }
    } else if (Array.isArray(obj.matrix) && obj.matrix.length === 16) {
      const mat = obj.matrix as number[];
      if (mat.every((n) => typeof n === 'number' && Number.isFinite(n))) {
        acc = concatTransform3D(acc, mat);
        applied = true;
        continue;
      }
    }

    if (matched) {
      acc = concatTransform3D(acc, m);
      applied = true;
    }
  }

  return applied ? acc : null;
}

function computePointerEvents(props: Record<string, unknown>): FabricPointerEvents {
  let raw = props.pointerEvents;
  if (raw === undefined && props.style != null) {
    raw = flattenStyle(props.style).pointerEvents;
  }
  if (raw === 'none' || raw === 'box-none' || raw === 'box-only' || raw === 'auto') {
    return raw;
  }
  return 'auto';
}

function resolvePointerEvents(node: FabricNodeHandle | undefined): FabricPointerEvents {
  if (!node) return 'auto';
  const cached = node._pointerEvents;
  if (cached !== undefined) return cached;
  const computed = computePointerEvents(node.props);
  node._pointerEvents = computed;
  return computed;
}

interface CachedShadowSceneBuild {
  readonly contextKey: string;
  readonly isTopLevelRoot: boolean;
  readonly input: SceneNodeInput;
  readonly entry: ShadowLayoutEntry;
}

const shadowSceneBuildCache = new WeakMap<FabricNodeHandle, CachedShadowSceneBuild>();
let fabricNodeMutationEpoch = 0;

/**
 * Invalidates cached shadow scene input, precomputed `pointerEvents`, and incremental
 * commit state after an in-place imperative mutation (such as `setNativeProps`).
 */
export function invalidateFabricNodeHandle(node: FabricNodeHandle): void {
  node._pointerEvents = computePointerEvents(node.props);
  node._mutationVersion = (node._mutationVersion ?? 0) + 1;
  shadowSceneBuildCache.delete(node);
  fabricNodeMutationEpoch += 1;
}

function resolveTagFromNodeOrTag(
  nodeOrTag: FabricNodeHandle | number | null | undefined,
): number | null {
  if (typeof nodeOrTag === 'number' && Number.isFinite(nodeOrTag)) return nodeOrTag;
  if (nodeOrTag && typeof nodeOrTag === 'object' && typeof nodeOrTag.reactTag === 'number') {
    return nodeOrTag.reactTag;
  }
  return null;
}

function roundCoord(n: number): number {
  return Math.round(n * 100) / 100;
}

// ============================================================================
// Yoga ShadowTree -> SceneNodeInput Builder (with SafeAreaView Inset Propagation)
// ============================================================================

interface SafeAreaEdges {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

interface SafeAreaOverlapSpec {
  basePadTop: number;
  basePadBottom: number;
  basePadLeft: number;
  basePadRight: number;
  insets: SafeAreaEdges;
  applyTop: boolean;
  applyBottom: boolean;
  applyLeft: boolean;
  applyRight: boolean;
}

interface ShadowLayoutEntry {
  node: FabricNodeHandle;
  foldedTextChildren: FabricNodeHandle[];
  childEntries: ShadowLayoutEntry[];
  safeAreaOverlap?: SafeAreaOverlapSpec;
  hasSafeAreaOverlapSubtree?: boolean;
  hasScrollContentWrapper?: boolean;
}

function expandYogaStyleShorthands(style: Record<string, unknown>): void {
  for (const [logical, physical] of [
    ['marginStart', 'marginLeft'],
    ['marginEnd', 'marginRight'],
    ['paddingStart', 'paddingLeft'],
    ['paddingEnd', 'paddingRight'],
    ['start', 'left'],
    ['end', 'right'],
  ] as const) {
    const val = style[logical];
    if (typeof val === 'number') {
      style[physical] = val;
      delete style[logical];
    }
  }
  if (style.flexBasis === 0 && typeof style.flexGrow === 'number' && style.flexGrow > 0) {
    style.flex = style.flexGrow;
  }
  if (typeof style.margin === 'number') {
    if (style.marginTop === undefined) style.marginTop = style.margin;
    if (style.marginBottom === undefined) style.marginBottom = style.margin;
    if (style.marginLeft === undefined) style.marginLeft = style.margin;
    if (style.marginRight === undefined) style.marginRight = style.margin;
  }
  if (typeof style.marginVertical === 'number') {
    if (style.marginTop === undefined) style.marginTop = style.marginVertical;
    if (style.marginBottom === undefined) style.marginBottom = style.marginVertical;
  }
  if (typeof style.marginHorizontal === 'number') {
    if (style.marginLeft === undefined) style.marginLeft = style.marginHorizontal;
    if (style.marginRight === undefined) style.marginRight = style.marginHorizontal;
  }
  if (typeof style.padding === 'number') {
    if (style.paddingTop === undefined) style.paddingTop = style.padding;
    if (style.paddingBottom === undefined) style.paddingBottom = style.padding;
    if (style.paddingLeft === undefined) style.paddingLeft = style.padding;
    if (style.paddingRight === undefined) style.paddingRight = style.padding;
  }
  if (typeof style.paddingVertical === 'number') {
    if (style.paddingTop === undefined) style.paddingTop = style.paddingVertical;
    if (style.paddingBottom === undefined) style.paddingBottom = style.paddingVertical;
  }
  if (typeof style.paddingHorizontal === 'number') {
    if (style.paddingLeft === undefined) style.paddingLeft = style.paddingHorizontal;
    if (style.paddingRight === undefined) style.paddingRight = style.paddingHorizontal;
  }
}

function parseScreenPresentation(props: Record<string, unknown>): NavigationHeaderPresentation {
  const raw = props.stackPresentation ?? props.presentation;
  if (
    raw === 'card' ||
    raw === 'modal' ||
    raw === 'fullScreenModal' ||
    raw === 'transparentModal' ||
    raw === 'containedModal' ||
    raw === 'containedTransparentModal' ||
    raw === 'formSheet' ||
    raw === 'pageSheet'
  ) {
    return raw;
  }
  return 'card';
}

function computeHeaderConfigMetrics(
  node: FabricNodeHandle,
  viewport: { width: number; height: number },
  remainingSafeAreaTop: number,
  deviceId?: DevicePresetId | ReferenceDeviceId,
  presentation: NavigationHeaderPresentation = 'card',
) {
  const headerShown = node.props.hidden !== true && node.props.headerShown !== false;
  const headerTransparent =
    node.props.translucent === true || node.props.headerTransparent === true;
  const largeTitle = node.props.largeTitle === true;
  const resolvedPresentation =
    node.props.presentation !== undefined || node.props.stackPresentation !== undefined
      ? parseScreenPresentation(node.props)
      : presentation;
  return resolveNavigationHeaderMetrics({
    deviceId,
    viewport,
    headerKind: 'native-uikit',
    headerShown,
    headerTransparent,
    largeTitle,
    presentation: resolvedPresentation,
    safeAreaTopOverride: remainingSafeAreaTop,
  });
}

function makeShadowContextKey(
  viewport: { width: number; height: number },
  safeArea: SafeAreaEdges,
  deviceId: DevicePresetId | ReferenceDeviceId | undefined,
  presentation: NavigationHeaderPresentation,
  mutationEpoch: number,
): string {
  return `${viewport.width}x${viewport.height}|${safeArea.top},${safeArea.right},${safeArea.bottom},${safeArea.left}|${deviceId ?? ''}|${presentation}|${mutationEpoch}`;
}

function buildShadowSceneInput(
  node: FabricNodeHandle,
  viewport: { width: number; height: number },
  remainingSafeArea: SafeAreaEdges,
  isTopLevelRoot: boolean,
  deviceId?: DevicePresetId | ReferenceDeviceId,
  screenPresentation: NavigationHeaderPresentation = 'card',
  contextKey?: string,
): { input: SceneNodeInput; entry: ShadowLayoutEntry } {
  const effectiveContextKey =
    contextKey ??
    makeShadowContextKey(
      viewport,
      remainingSafeArea,
      deviceId,
      screenPresentation,
      fabricNodeMutationEpoch,
    );
  const cached = shadowSceneBuildCache.get(node);
  if (
    cached !== undefined &&
    cached.contextKey === effectiveContextKey &&
    cached.isTopLevelRoot === isTopLevelRoot
  ) {
    return { input: cached.input, entry: cached.entry };
  }

  const rawStyle = flattenStyle(node.props.style);
  const style: Record<string, unknown> = { ...rawStyle };

  // Yoga resolves `*Start` / `*End` edges by LTR layout direction and `flexBasis: 0` + `flexGrow: g` -> `flex: g`
  for (const [logical, physical] of [
    ['marginStart', 'marginLeft'],
    ['marginEnd', 'marginRight'],
    ['paddingStart', 'paddingLeft'],
    ['paddingEnd', 'paddingRight'],
    ['start', 'left'],
    ['end', 'right'],
  ] as const) {
    const val = style[logical];
    if (typeof val === 'number') {
      style[physical] = val;
      delete style[logical];
    }
  }
  if (style.flexBasis === 0 && typeof style.flexGrow === 'number' && style.flexGrow > 0) {
    style.flex = style.flexGrow;
  }

  // React Native RCTText defaults to 14pt when fontSize is unspecified
  if (isParagraphView(node.componentView) && style.fontSize === undefined) {
    style.fontSize = 14;
  }

  // Expand React Native Yoga shorthand margins/paddings into explicit edges for `computeLayout`
  if (typeof style.margin === 'number') {
    if (style.marginTop === undefined) style.marginTop = style.margin;
    if (style.marginBottom === undefined) style.marginBottom = style.margin;
    if (style.marginLeft === undefined) style.marginLeft = style.margin;
    if (style.marginRight === undefined) style.marginRight = style.margin;
  }
  if (typeof style.marginVertical === 'number') {
    if (style.marginTop === undefined) style.marginTop = style.marginVertical;
    if (style.marginBottom === undefined) style.marginBottom = style.marginVertical;
  }
  if (typeof style.marginHorizontal === 'number') {
    if (style.marginLeft === undefined) style.marginLeft = style.marginHorizontal;
    if (style.marginRight === undefined) style.marginRight = style.marginHorizontal;
  }
  if (typeof style.padding === 'number') {
    if (style.paddingTop === undefined) style.paddingTop = style.padding;
    if (style.paddingBottom === undefined) style.paddingBottom = style.padding;
    if (style.paddingLeft === undefined) style.paddingLeft = style.padding;
    if (style.paddingRight === undefined) style.paddingRight = style.padding;
  }
  if (typeof style.paddingVertical === 'number') {
    if (style.paddingTop === undefined) style.paddingTop = style.paddingVertical;
    if (style.paddingBottom === undefined) style.paddingBottom = style.paddingVertical;
  }
  if (typeof style.paddingHorizontal === 'number') {
    if (style.paddingLeft === undefined) style.paddingLeft = style.paddingHorizontal;
    if (style.paddingRight === undefined) style.paddingRight = style.paddingHorizontal;
  }

  // Propagate top-level backgroundColor prop (e.g. `<ScrollView backgroundColor="#1b262c">`)
  if (typeof node.props.backgroundColor === 'string' && style.backgroundColor === undefined) {
    style.backgroundColor = node.props.backgroundColor;
  }

  // Root & ScrollView & Header & SafeAreaProvider & SVG defaults matching React Native Yoga behavior
  if (isTopLevelRoot || node.componentView === 'RCTRootComponentView') {
    if (style.width === undefined) style.width = viewport.width;
    if (style.height === undefined) style.height = viewport.height;
    if (style.flexDirection === undefined) style.flexDirection = 'column';
  } else if (isScrollView(node.componentView)) {
    if (style.flex === undefined && style.height === undefined) style.flex = 1;
    if (style.flexDirection === undefined) {
      style.flexDirection = node.props.horizontal ? 'row' : 'column';
    }
    if (style.overflow === undefined) style.overflow = 'hidden';
  } else if (node.componentView === 'RNSScreenStackHeaderConfig') {
    const headerMetrics = computeHeaderConfigMetrics(
      node,
      viewport,
      remainingSafeArea.top,
      deviceId,
      screenPresentation,
    );
    if (style.width === undefined) style.width = viewport.width;
    if (!headerMetrics.headerShown) {
      if (style.height === undefined) style.height = 0;
      style.display = 'none';
    } else {
      if (style.height === undefined) style.height = headerMetrics.totalHeightPt;
      if (headerMetrics.headerTransparent) {
        if (style.position === undefined) style.position = 'absolute';
        if (style.top === undefined) style.top = 0;
        if (style.left === undefined) style.left = 0;
        if (style.backgroundColor === undefined) style.backgroundColor = 'transparent';
      }
    }
  } else if (
    node.componentView === 'SafeAreaProvider' ||
    node.componentView === 'RNGestureHandlerRootView' ||
    node.componentView === 'ModalHostView'
  ) {
    if (style.flex === undefined && style.height === undefined) style.flex = 1;
  } else if (node.componentView.startsWith('RNSVG')) {
    if (style.width === undefined && typeof node.props.width === 'number') {
      style.width = node.props.width;
    }
    if (style.height === undefined && typeof node.props.height === 'number') {
      style.height = node.props.height;
    }
  }

  // SafeAreaView inset propagation (mirrors iOS RNCSafeAreaView Yoga padding)
  let nextSafeArea: SafeAreaEdges = remainingSafeArea;
  let safeAreaOverlap: SafeAreaOverlapSpec | undefined;
  if (isSafeAreaView(node.componentView)) {
    const propInsets = node.props.safeAreaInsets as Partial<SafeAreaEdges> | undefined;
    const effectiveInsets: SafeAreaEdges = {
      top: numOr(propInsets?.top, remainingSafeArea.top),
      right: numOr(propInsets?.right, remainingSafeArea.right),
      bottom: numOr(propInsets?.bottom, remainingSafeArea.bottom),
      left: numOr(propInsets?.left, remainingSafeArea.left),
    };
    // If caller already positioned the RNCSafeAreaView explicitly at `top >= effectiveInsets.top`,
    // do not double-pad it.
    const alreadyOffsetTop =
      typeof style.top === 'number' && Number.isFinite(style.top) && style.top > 0;
    const rawEdges = node.props.edges;
    const hasEdge = (edge: 'top' | 'bottom' | 'left' | 'right'): boolean => {
      if (Array.isArray(rawEdges)) return (rawEdges as string[]).includes(edge);
      if (rawEdges && typeof rawEdges === 'object') {
        const mode = (rawEdges as Record<string, unknown>)[edge];
        return mode !== undefined && mode !== 'off';
      }
      return true;
    };
    const applyTop = !alreadyOffsetTop && hasEdge('top');
    const applyBottom = !alreadyOffsetTop && hasEdge('bottom');
    const applyLeft = hasEdge('left');
    const applyRight = hasEdge('right');

    const basePad = numOr(style.padding, 0);
    const basePadV = numOr(style.paddingVertical, basePad);
    const basePadH = numOr(style.paddingHorizontal, basePad);
    const basePadTop = numOr(style.paddingTop, basePadV);
    const basePadBottom = numOr(style.paddingBottom, basePadV);
    const basePadLeft = numOr(style.paddingLeft, basePadH);
    const basePadRight = numOr(style.paddingRight, basePadH);

    if (applyTop && effectiveInsets.top > 0) {
      style.paddingTop = basePadTop + effectiveInsets.top;
    }
    if (applyBottom && effectiveInsets.bottom > 0) {
      style.paddingBottom = basePadBottom + effectiveInsets.bottom;
    }
    if (applyLeft && effectiveInsets.left > 0) {
      style.paddingLeft = basePadLeft + effectiveInsets.left;
    }
    if (applyRight && effectiveInsets.right > 0) {
      style.paddingRight = basePadRight + effectiveInsets.right;
    }

    // For RN built-in SafeAreaView (no explicit edges override), UIView.safeAreaInsets
    // only applies insets on edges whose laid-out frame actually overlaps the window's safe area.
    if (rawEdges === undefined) {
      safeAreaOverlap = {
        basePadTop,
        basePadBottom,
        basePadLeft,
        basePadRight,
        insets: effectiveInsets,
        applyTop,
        applyBottom,
        applyLeft,
        applyRight,
      };
    }

    nextSafeArea = {
      top: applyTop ? 0 : remainingSafeArea.top,
      right: applyRight ? 0 : remainingSafeArea.right,
      bottom: applyBottom ? 0 : remainingSafeArea.bottom,
      left: applyLeft ? 0 : remainingSafeArea.left,
    };
  }

  // Fold RCTRawText / RawText / nested text fragments into parent Text/RCTParagraphComponentView
  const foldedTextChildren: FabricNodeHandle[] = [];
  const childInputs: SceneNodeInput[] = [];
  const childEntries: ShadowLayoutEntry[] = [];

  // RNSScreen: coordinate presentation (card vs. formSheet/pageSheet) and RNSScreenStackHeaderConfig
  // safe-area inset consumption so child SafeAreaView nodes never double-count status bar height.
  let childPresentation: NavigationHeaderPresentation = screenPresentation;
  let contentSafeArea: SafeAreaEdges = nextSafeArea;
  let headerSafeArea: SafeAreaEdges = nextSafeArea;
  if (node.componentView === 'RNSScreen') {
    childPresentation = parseScreenPresentation(node.props);
    const isSheetModal = childPresentation === 'formSheet' || childPresentation === 'pageSheet';
    headerSafeArea = isSheetModal ? { ...nextSafeArea, top: 0 } : nextSafeArea;
    contentSafeArea = headerSafeArea;

    const headerChild = node.children.find(
      (c) => c.componentView === 'RNSScreenStackHeaderConfig',
    );
    if (headerChild) {
      const hm = computeHeaderConfigMetrics(
        headerChild,
        viewport,
        headerSafeArea.top,
        deviceId,
        childPresentation,
      );
      contentSafeArea = { ...headerSafeArea, top: hm.contentSafeAreaTopPt };
    }
  }

  const contentContextKey =
    contentSafeArea === remainingSafeArea && childPresentation === screenPresentation
      ? effectiveContextKey
      : makeShadowContextKey(
          viewport,
          contentSafeArea,
          deviceId,
          childPresentation,
          fabricNodeMutationEpoch,
        );
  const headerContextKey =
    headerSafeArea === contentSafeArea
      ? contentContextKey
      : makeShadowContextKey(
          viewport,
          headerSafeArea,
          deviceId,
          childPresentation,
          fabricNodeMutationEpoch,
        );

  if (node.componentView === 'RCTParagraphComponentView' || node.componentView === 'Text') {
    for (const child of node.children) {
      if (isFoldableRawTextChild(child)) {
        foldedTextChildren.push(child);
      } else {
        const built = buildShadowSceneInput(
          child,
          viewport,
          contentSafeArea,
          false,
          deviceId,
          childPresentation,
          contentContextKey,
        );
        childInputs.push(built.input);
        childEntries.push(built.entry);
      }
    }
  } else {
    for (const child of node.children) {
      const isHeader =
        node.componentView === 'RNSScreen' &&
        child.componentView === 'RNSScreenStackHeaderConfig';
      const built = buildShadowSceneInput(
        child,
        viewport,
        isHeader ? headerSafeArea : contentSafeArea,
        false,
        deviceId,
        childPresentation,
        isHeader ? headerContextKey : contentContextKey,
      );
      childInputs.push(built.input);
      childEntries.push(built.entry);
    }
  }

  const mergedProps: Record<string, unknown> = { ...node.props, ...style };
  const textValue = extractTextValue(node, mergedProps, node.componentView);
  const imageUri = isImageView(node.componentView) ? extractImageSourceUri(mergedProps) : null;

  let effectiveChildren: SceneNodeInput[] | undefined =
    childInputs.length > 0 ? childInputs : undefined;
  let hasScrollContentWrapper = false;
  if (
    isScrollView(node.componentView) &&
    node.props.contentContainerStyle != null &&
    childInputs.length > 0
  ) {
    const contentStyle: Record<string, unknown> = {
      flexDirection: node.props.horizontal ? 'row' : 'column',
      ...flattenStyle(node.props.contentContainerStyle),
    };
    expandYogaStyleShorthands(contentStyle);
    effectiveChildren = [
      {
        type: 'View',
        style: contentStyle as SceneNodeInput['style'],
        children: childInputs,
      },
    ];
    hasScrollContentWrapper = true;
  }

  const input: SceneNodeInput = {
    type: sceneNodeTypeForView(node.componentView),
    testID: typeof node.props.testID === 'string' ? node.props.testID : undefined,
    style: style as SceneNodeInput['style'],
    text: textValue ?? undefined,
    placeholder:
      isTextInputView(node.componentView) && typeof node.props.placeholder === 'string'
        ? node.props.placeholder
        : undefined,
    imagePath: imageUri ?? undefined,
    ...(node.props.keyboardAvoiding && typeof node.props.keyboardAvoiding === 'object'
      ? {
          props: {
            keyboardAvoiding: node.props.keyboardAvoiding as NonNullable<
              SceneNodeInput['props']
            >['keyboardAvoiding'],
          },
        }
      : {}),
    children: effectiveChildren,
  };

  let hasSafeAreaOverlapSubtree = safeAreaOverlap !== undefined;
  if (!hasSafeAreaOverlapSubtree) {
    for (let i = 0; i < childEntries.length; i++) {
      if (childEntries[i]!.hasSafeAreaOverlapSubtree) {
        hasSafeAreaOverlapSubtree = true;
        break;
      }
    }
  }

  const entry: ShadowLayoutEntry = {
    node,
    foldedTextChildren,
    childEntries,
    safeAreaOverlap,
    hasSafeAreaOverlapSubtree: hasSafeAreaOverlapSubtree || undefined,
    hasScrollContentWrapper: hasScrollContentWrapper || undefined,
  };

  if (!hasSafeAreaOverlapSubtree) {
    shadowSceneBuildCache.set(node, {
      contextKey: effectiveContextKey,
      isTopLevelRoot,
      input,
      entry,
    });
  }

  return { input, entry };
}

function refineSafeAreaOverlap(
  input: SceneNodeInput,
  entry: ShadowLayoutEntry | null,
  layout: LayoutNode,
  windowRect: { x: number; y: number; width: number; height: number },
): boolean {
  if (entry && !entry.hasSafeAreaOverlapSubtree) return false;
  let changed = false;
  if (entry?.safeAreaOverlap && input.style) {
    const spec = entry.safeAreaOverlap;
    const r = layout.modelRect;
    const overlap = (inset: number, distance: number, extent: number) =>
      Math.min(extent, Math.max(0, inset - distance));
    const nextTop =
      spec.basePadTop + (spec.applyTop ? overlap(spec.insets.top, r.y - windowRect.y, r.height) : 0);
    const nextBottom =
      spec.basePadBottom +
      (spec.applyBottom
        ? overlap(spec.insets.bottom, windowRect.y + windowRect.height - (r.y + r.height), r.height)
        : 0);
    const nextLeft =
      spec.basePadLeft + (spec.applyLeft ? overlap(spec.insets.left, r.x - windowRect.x, r.width) : 0);
    const nextRight =
      spec.basePadRight +
      (spec.applyRight
        ? overlap(spec.insets.right, windowRect.x + windowRect.width - (r.x + r.width), r.width)
        : 0);
    const st = input.style as Record<string, unknown>;
    for (const [key, val] of [
      ['paddingTop', nextTop],
      ['paddingBottom', nextBottom],
      ['paddingLeft', nextLeft],
      ['paddingRight', nextRight],
    ] as const) {
      if (Math.abs(numOr(st[key], 0) - val) > 1e-6) {
        st[key] = val;
        changed = true;
      }
    }
  }
  const inputChildren = entry?.hasScrollContentWrapper
    ? (input.children?.[0]?.children ?? [])
    : (input.children ?? []);
  const layoutChildren = entry?.hasScrollContentWrapper
    ? (layout.children[0]?.children ?? [])
    : layout.children;
  const entryChildren = entry?.childEntries ?? [];
  const count = Math.min(inputChildren.length, layoutChildren.length);
  for (let i = 0; i < count; i++) {
    if (
      refineSafeAreaOverlap(
        inputChildren[i]!,
        entryChildren[i] ?? null,
        layoutChildren[i]!,
        windowRect,
      )
    ) {
      changed = true;
    }
  }
  return changed;
}

function layoutShadowTree(
  input: SceneNodeInput,
  entry: ShadowLayoutEntry | null,
  layoutViewport: { x: number; y: number; width: number; height: number },
): LayoutNode {
  let laidOut = applyReactNativeFlexLayout(
    computeLayout(input, layoutViewport, { borderBox: true }),
    layoutViewport,
  );
  for (let pass = 0; pass < 3 && refineSafeAreaOverlap(input, entry, laidOut, layoutViewport); pass++) {
    laidOut = applyReactNativeFlexLayout(
      computeLayout(input, layoutViewport, { borderBox: true }),
      layoutViewport,
    );
  }
  return laidOut;
}

// ============================================================================
// Core Fabric Bridge Factory
// ============================================================================

export function createFabricBridge(options: FabricBridgeOptions = {}): FabricBridge {
  const viewport = {
    width: options.viewport?.width ?? 393,
    height: options.viewport?.height ?? 852,
    scale: options.viewport?.scale ?? 3,
  };
  const safeAreaInsets = {
    top: options.safeAreaInsets?.top ?? 59,
    right: options.safeAreaInsets?.right ?? 0,
    bottom: options.safeAreaInsets?.bottom ?? 34,
    left: options.safeAreaInsets?.left ?? 0,
  };

  // Image URI <-> numeric imageId registry for binary OP_CONTENT.IMAGE records
  let nextImageId = 1;
  const imageUriToId = new Map<string, number>();
  const imageIdToResolved = new Map<number, ResolvedImage>();

  const registerImageUri = (uri: string): number => {
    const existing = imageUriToId.get(uri);
    if (existing !== undefined) return existing;
    const id = nextImageId++;
    imageUriToId.set(uri, id);
    imageIdToResolved.set(id, { imagePath: uri });
    return id;
  };

  const applier = new SceneCommitApplier({
    resolveImage: (imageId) => imageIdToResolved.get(imageId) ?? options.resolveImage?.(imageId),
  });

  const globalObject: Record<string, unknown> = options.globalObject ?? {};
  const jsiBridge = createWasmJsiHostImports({ globalObject });

  // Tracked Fabric layers & shadow nodes currently mounted in `SceneCommitApplier`
  let sequence = 0;
  let commitCount = 0;
  let lastCommitBytes: Uint8Array | null = null;
  let eventHandler: FabricEventHandler | null = null;

  // Map reactTag <-> layerId (uint32 >= 1), shadow nodes, and Yoga layout metrics
  let nextLayerId = 1;
  const tagToLayerId = new Map<number, number>();
  const layerIdToTag = new Map<number, number>();
  const mountedLayerIds = new Set<number>();
  const mountedViewTypeByLayerId = new Map<number, FabricComponentViewName>();
  const rootLayerIdByRootTag = new Map<number, number>();
  const mountedShadowNodesByTag = new Map<number, FabricNodeHandle>();
  const layoutMetricsByTag = new Map<number, FabricLayoutMetrics>();
  const mountedTagsByRoot = new Map<number, Set<number>>();
  const mountedLayerIdsByRoot = new Map<number, Set<number>>();

  // Incremental commit state keyed by layerId (cleared on purgeTag & reset)
  interface CommittedFrameState {
    x: number;
    y: number;
    w: number;
    h: number;
    pageX: number;
    pageY: number;
    bx: number;
    by: number;
    opticalDy: number;
  }
  const lastCommittedNodeByLayerId = new Map<number, FabricNodeHandle>();
  const lastCommittedMutationVersionByLayerId = new Map<number, number>();
  const lastCommittedFrameByLayerId = new Map<number, CommittedFrameState>();
  const lastChildrenByParentLayerId = new Map<number, number[]>();
  const lastParentByLayerId = new Map<number, number | null>();
  const lastContentSigByLayerId = new Map<number, string>();

  const purgeLayerCaches = (layerId: number): void => {
    lastCommittedNodeByLayerId.delete(layerId);
    lastCommittedMutationVersionByLayerId.delete(layerId);
    lastCommittedFrameByLayerId.delete(layerId);
    lastChildrenByParentLayerId.delete(layerId);
    lastParentByLayerId.delete(layerId);
    lastContentSigByLayerId.delete(layerId);
  };

  const computeFoldedMutationVersion = (folded: FabricNodeHandle[]): number => {
    if (folded.length === 0) return 0;
    let total = 0;
    for (let i = 0; i < folded.length; i++) {
      const child = folded[i]!;
      total += child._mutationVersion ?? 0;
      if (child.children.length > 0) {
        total += computeFoldedMutationVersion(child.children);
      }
    }
    return total;
  };

  // JS Responder & dispatched command tracking
  let jsResponder: FabricJSResponderState | null = null;
  const dispatchedCommands: FabricCommandRecord[] = [];

  const ensureLayerIdForTag = (tag: number): number => {
    const existing = tagToLayerId.get(tag);
    if (existing !== undefined) return existing;
    const id = nextLayerId++;
    tagToLayerId.set(tag, id);
    layerIdToTag.set(id, tag);
    return id;
  };

  const purgeTag = (tag: number): void => {
    const layerId = tagToLayerId.get(tag);
    if (layerId !== undefined) {
      tagToLayerId.delete(tag);
      layerIdToTag.delete(layerId);
      mountedLayerIds.delete(layerId);
      mountedViewTypeByLayerId.delete(layerId);
      purgeLayerCaches(layerId);
    }
    mountedShadowNodesByTag.delete(tag);
    layoutMetricsByTag.delete(tag);
    if (jsResponder && jsResponder.reactTag === tag) {
      jsResponder = null;
    }
  };

  const emitCommitBytes = (ops: CommitOp[]): Uint8Array => {
    sequence += 1;
    const bytes = encodeCommit({ sequence, ops });
    lastCommitBytes = bytes;
    applier.applyBytes(bytes);
    if (options.compositor) {
      options.compositor.commitAndRender(bytes, 0, 0, true);
    }
    options.onCommit?.(bytes, sequence);
    commitCount += 1;
    return bytes;
  };

  // Live Appearance & DynamicType bridge (synced with `index.ts` when loaded, with local fallback)
  let fallbackColorScheme: 'light' | 'dark' = 'light';
  const getLiveAppearanceBridge = ():
    | {
        getColorScheme: () => 'light' | 'dark';
        setColorScheme: (scheme: 'light' | 'dark' | null | undefined) => 'light' | 'dark';
        getDynamicTypeScale: () => number;
      }
    | undefined => {
    const b = (globalThis as Record<string, unknown>).__openpeachAppearanceBridge as
      | {
          getColorScheme?: () => 'light' | 'dark';
          setColorScheme?: (scheme: 'light' | 'dark' | null | undefined) => 'light' | 'dark';
          getDynamicTypeScale?: () => number;
        }
      | undefined;
    if (b && typeof b.getColorScheme === 'function' && typeof b.getDynamicTypeScale === 'function') {
      return b as {
        getColorScheme: () => 'light' | 'dark';
        setColorScheme: (scheme: 'light' | 'dark' | null | undefined) => 'light' | 'dark';
        getDynamicTypeScale: () => number;
      };
    }
    return undefined;
  };

  // TurboModule registry with built-in iOS / RN / Expo core modules
  const turboModules = new Map<string, Record<string, unknown>>([
    [
      'PlatformConstants',
      {
        getConstants: () => ({
          osVersion: '27.2',
          systemName: 'iOS',
          interfaceIdiom: 'phone',
          isTesting: false,
          reactNativeVersion: { major: 0, minor: 89, patch: 1 },
        }),
      },
    ],
    [
      'DeviceInfo',
      {
        getConstants: () => {
          const liveFontScale = getLiveAppearanceBridge()?.getDynamicTypeScale() ?? 1;
          return {
            Dimensions: {
              window: {
                width: viewport.width,
                height: viewport.height,
                scale: viewport.scale,
                fontScale: liveFontScale,
              },
              screen: {
                width: viewport.width,
                height: viewport.height,
                scale: viewport.scale,
                fontScale: liveFontScale,
              },
            },
          };
        },
      },
    ],
    [
      'Appearance',
      {
        getColorScheme: () => getLiveAppearanceBridge()?.getColorScheme() ?? fallbackColorScheme,
        setColorScheme: (scheme: 'light' | 'dark' | null | undefined) => {
          const normalized: 'light' | 'dark' = scheme === 'dark' ? 'dark' : 'light';
          fallbackColorScheme = normalized;
          const live = getLiveAppearanceBridge();
          if (live && typeof live.setColorScheme === 'function') {
            return live.setColorScheme(normalized);
          }
          return normalized;
        },
      },
    ],
    [
      'AppState',
      {
        getConstants: () => ({ initialAppState: 'active' }),
        getCurrentAppState: (success: (s: { app_state: string }) => void) =>
          success({ app_state: 'active' }),
      },
    ],
    [
      'StatusBarManager',
      {
        getConstants: () => ({ HEIGHT: safeAreaInsets.top }),
        getHeight: (cb: (res: { height: number }) => void) => cb({ height: safeAreaInsets.top }),
      },
    ],
    [
      'RNCSafeAreaContext',
      {
        getConstants: () => ({
          initialWindowMetrics: {
            frame: { x: 0, y: 0, width: viewport.width, height: viewport.height },
            insets: { ...safeAreaInsets },
          },
        }),
      },
    ],
    [
      'RNSModule',
      {
        getConstants: () => ({}),
      },
    ],
  ]);

  if (options.turboModules) {
    for (const [name, mod] of Object.entries(options.turboModules)) {
      turboModules.set(name, mod);
    }
  }

  const turboModuleProxy = (name: string): Record<string, unknown> | null => {
    return turboModules.get(name) ?? null;
  };

  // Register shadow nodes + Yoga layout metrics and emit incremental binary CommitOps
  const emitShadowEntryOps = (
    entry: ShadowLayoutEntry,
    layoutNode: LayoutNode | null,
    parentLayerId: number | null,
    parentOriginX: number,
    parentOriginY: number,
    childIndex: number,
    nextMountedLayers: Set<number>,
    nextCommittedTags: Set<number>,
    ops: CommitOp[],
    forceInsert = true,
  ): void => {
    const { node } = entry;
    const layerId = ensureLayerIdForTag(node.reactTag);
    nextMountedLayers.add(layerId);
    nextCommittedTags.add(node.reactTag);
    mountedViewTypeByLayerId.set(layerId, node.componentView);
    mountedShadowNodesByTag.set(node.reactTag, node);

    const kind = layerKindForView(node.componentView);
    const isExistingLayer = mountedLayerIds.has(layerId);
    if (!isExistingLayer) {
      ops.push({ op: 'create', id: layerId, kind });
      mountedLayerIds.add(layerId);
    }

    const prevParent = lastParentByLayerId.get(layerId);
    const parentChanged = prevParent !== parentLayerId;
    if (parentLayerId !== null && (!isExistingLayer || forceInsert || parentChanged)) {
      ops.push({ op: 'insert', parent: parentLayerId, id: layerId, index: childIndex });
    }
    lastParentByLayerId.set(layerId, parentLayerId);

    const nodeMutVer =
      (node._mutationVersion ?? 0) + computeFoldedMutationVersion(entry.foldedTextChildren);
    const sameNode =
      isExistingLayer &&
      lastCommittedNodeByLayerId.get(layerId) === node &&
      lastCommittedMutationVersionByLayerId.get(layerId) === nodeMutVer;

    let pageX: number;
    let pageY: number;
    let x: number;
    let y: number;
    let w: number;
    let h: number;
    let merged: Record<string, unknown> | null = null;

    if (layoutNode) {
      pageX = roundCoord(layoutNode.modelRect.x);
      pageY = roundCoord(layoutNode.modelRect.y);
      x = roundCoord(layoutNode.modelRect.x - parentOriginX);
      y = roundCoord(layoutNode.modelRect.y - parentOriginY);
      w = Math.max(0, roundCoord(layoutNode.modelRect.width));
      h = Math.max(0, roundCoord(layoutNode.modelRect.height));
    } else {
      const style = flattenStyle(node.props.style);
      merged = { ...node.props, ...style };
      const isRoot = node.componentView === 'RCTRootComponentView';
      const isHeaderConfig = node.componentView === 'RNSScreenStackHeaderConfig';
      const defaultW = isRoot ? viewport.width : isHeaderConfig ? viewport.width : 0;
      const defaultH = isRoot
        ? viewport.height
        : isHeaderConfig
          ? computeHeaderConfigMetrics(node, viewport, safeAreaInsets.top, options.deviceId)
              .totalHeightPt
          : 0;
      pageX = numOr(merged.left ?? merged.x, 0) + parentOriginX;
      pageY = numOr(merged.top ?? merged.y, 0) + parentOriginY;
      x = numOr(merged.left ?? merged.x, 0);
      y = numOr(merged.top ?? merged.y, 0);
      w = numOr(merged.width, defaultW);
      h = numOr(merged.height, defaultH);
    }

    // ScrollView contentOffset maps to CALayer bounds origin.
    // Preserve live native scroll offset across React re-renders unless props explicitly set contentOffset.
    let boundsX = 0;
    let boundsY = 0;
    if (isScrollView(node.componentView)) {
      const offset = node.props.contentOffset as { x?: unknown; y?: unknown } | undefined;
      if (offset && typeof offset === 'object') {
        boundsX = numOr(offset.x, 0);
        boundsY = numOr(offset.y, 0);
      } else if (isExistingLayer && applier.has(layerId)) {
        const prevBounds = applier.modelValue(layerId, OP_FIELD.BOUNDS.id);
        if (prevBounds && prevBounds.type === OP_VT.RECT) {
          boundsX = prevBounds.value[0]!;
          boundsY = prevBounds.value[1]!;
        }
      }
    }

    if (sameNode) {
      const lastFrame = lastCommittedFrameByLayerId.get(layerId);
      const localFrameChanged =
        !lastFrame ||
        lastFrame.x !== x ||
        lastFrame.y !== y ||
        lastFrame.w !== w ||
        lastFrame.h !== h ||
        lastFrame.bx !== boundsX ||
        lastFrame.by !== boundsY;
      const pageOriginChanged =
        !lastFrame || lastFrame.pageX !== pageX || lastFrame.pageY !== pageY;

      if (localFrameChanged || pageOriginChanged) {
        const metrics: FabricLayoutMetrics = { x, y, width: w, height: h, pageX, pageY };
        layoutMetricsByTag.set(node.reactTag, metrics);
        for (let f = 0; f < entry.foldedTextChildren.length; f++) {
          const folded = entry.foldedTextChildren[f]!;
          nextCommittedTags.add(folded.reactTag);
          mountedShadowNodesByTag.set(folded.reactTag, folded);
          layoutMetricsByTag.set(folded.reactTag, metrics);
        }
      } else if (entry.foldedTextChildren.length > 0) {
        for (let f = 0; f < entry.foldedTextChildren.length; f++) {
          nextCommittedTags.add(entry.foldedTextChildren[f]!.reactTag);
        }
      }

      if (localFrameChanged) {
        const opticalDy = lastFrame?.opticalDy ?? 0;
        ops.push({
          op: 'setLayer',
          id: layerId,
          fields: [
            { field: OP_FIELD.BOUNDS.id, value: { type: OP_VT.RECT, value: [boundsX, boundsY, w, h] } },
            {
              field: OP_FIELD.POSITION.id,
              value: { type: OP_VT.VEC2, value: [x + w * 0.5, y + h * 0.5 + opticalDy] },
            },
          ],
        });
        lastCommittedFrameByLayerId.set(layerId, {
          x,
          y,
          w,
          h,
          pageX,
          pageY,
          bx: boundsX,
          by: boundsY,
          opticalDy,
        });
      } else if (pageOriginChanged && lastFrame) {
        lastFrame.pageX = pageX;
        lastFrame.pageY = pageY;
      }
    } else {
      const metrics: FabricLayoutMetrics = { x, y, width: w, height: h, pageX, pageY };
      layoutMetricsByTag.set(node.reactTag, metrics);

      // Track folded raw-text child tags so findShadowNodeByTag_DEPRECATED & cleanup stay consistent
      for (let f = 0; f < entry.foldedTextChildren.length; f++) {
        const folded = entry.foldedTextChildren[f]!;
        nextCommittedTags.add(folded.reactTag);
        mountedShadowNodesByTag.set(folded.reactTag, folded);
        layoutMetricsByTag.set(folded.reactTag, metrics);
      }
      if (!merged) {
        const style = flattenStyle(node.props.style);
        merged = { ...node.props, ...style };
      }
      const isHeaderConfig = node.componentView === 'RNSScreenStackHeaderConfig';

      const textInputOpticalDy =
        isTextInputView(node.componentView) &&
        merged.lineHeight == null &&
        merged.translateY == null
          ? -Math.round(numOr(merged.fontSize, 17) * 0.03 * 3) / 3
          : 0;

      const fields: LayerFieldValue[] = [
        { field: OP_FIELD.BOUNDS.id, value: { type: OP_VT.RECT, value: [boundsX, boundsY, w, h] } },
        {
          field: OP_FIELD.POSITION.id,
          value: { type: OP_VT.VEC2, value: [x + w * 0.5, y + h * 0.5 + textInputOpticalDy] },
        },
      ];

      const transform3D = parseRNTransformToCATransform3D(merged.transform);
      if (transform3D) {
        fields.push({
          field: OP_FIELD.TRANSFORM.id,
          value: { type: OP_VT.TRANSFORM3D, value: transform3D },
        });
      } else if (isExistingLayer) {
        fields.push({
          field: OP_FIELD.TRANSFORM.id,
          value: { type: OP_VT.TRANSFORM3D, value: IDENTITY_TRANSFORM_3D.slice() },
        });
      }

      if (typeof merged.opacity === 'number' && Number.isFinite(merged.opacity)) {
        fields.push({
          field: OP_FIELD.OPACITY.id,
          value: { type: OP_VT.F64, value: merged.opacity },
        });
      } else if (isExistingLayer) {
        fields.push({
          field: OP_FIELD.OPACITY.id,
          value: { type: OP_VT.F64, value: 1 },
        });
      }

      if (typeof merged.zIndex === 'number' && Number.isFinite(merged.zIndex)) {
        fields.push({
          field: OP_FIELD.Z_POSITION.id,
          value: { type: OP_VT.F64, value: merged.zIndex },
        });
      } else if (isExistingLayer) {
        fields.push({
          field: OP_FIELD.Z_POSITION.id,
          value: { type: OP_VT.F64, value: 0 },
        });
      }

      const isHiddenModal = node.componentView === 'ModalHostView' && merged.visible === false;
      const isHiddenHeader =
        isHeaderConfig && (merged.hidden === true || merged.headerShown === false);
      const isHiddenSpinner =
        node.componentView === 'ActivityIndicator' &&
        merged.animating === false &&
        merged.hidesWhenStopped !== false;
      if (
        merged.hidden === true ||
        merged.display === 'none' ||
        isHiddenModal ||
        isHiddenHeader ||
        isHiddenSpinner
      ) {
        fields.push({ field: OP_FIELD.HIDDEN.id, value: { type: OP_VT.U32, value: 1 } });
      } else if (
        merged.hidden === false ||
        merged.display === 'flex' ||
        node.componentView === 'ModalHostView' ||
        node.componentView === 'ActivityIndicator' ||
        isExistingLayer
      ) {
        fields.push({ field: OP_FIELD.HIDDEN.id, value: { type: OP_VT.U32, value: 0 } });
      }

      const bgColor =
        parseRgbaColor(merged.backgroundColor) ??
        (node.componentView === 'ExpoLinearGradient' &&
        Array.isArray(merged.colors) &&
        merged.colors.length > 0
          ? parseRgbaColor(merged.colors[0])
          : null);
      if (bgColor) {
        fields.push({
          field: OP_FIELD.BACKGROUND_COLOR.id,
          value: { type: OP_VT.COLOR, value: bgColor },
        });
      } else if (isExistingLayer) {
        fields.push({
          field: OP_FIELD.BACKGROUND_COLOR.id,
          value: { type: OP_VT.COLOR, value: [0, 0, 0, 0] },
        });
      }

      if (typeof merged.borderRadius === 'number' && Number.isFinite(merged.borderRadius)) {
        fields.push({
          field: OP_FIELD.CORNER_RADIUS.id,
          value: { type: OP_VT.F64, value: merged.borderRadius },
        });
        fields.push({
          field: OP_FIELD.CORNER_CURVE.id,
          value: { type: OP_VT.U32, value: OP_CORNER_CURVE.CONTINUOUS },
        });
      } else if (isExistingLayer) {
        fields.push({
          field: OP_FIELD.CORNER_RADIUS.id,
          value: { type: OP_VT.F64, value: 0 },
        });
      }

      if (typeof merged.borderWidth === 'number' && Number.isFinite(merged.borderWidth)) {
        fields.push({
          field: OP_FIELD.BORDER_WIDTH.id,
          value: { type: OP_VT.F64, value: merged.borderWidth },
        });
      } else if (isExistingLayer) {
        fields.push({
          field: OP_FIELD.BORDER_WIDTH.id,
          value: { type: OP_VT.F64, value: 0 },
        });
      }

      const borderColor = parseRgbaColor(merged.borderColor);
      if (borderColor) {
        fields.push({
          field: OP_FIELD.BORDER_COLOR.id,
          value: { type: OP_VT.COLOR, value: borderColor },
        });
      } else if (isExistingLayer) {
        fields.push({
          field: OP_FIELD.BORDER_COLOR.id,
          value: { type: OP_VT.COLOR, value: [0, 0, 0, 1] },
        });
      }

      if (
        merged.overflow === 'hidden' ||
        isScrollView(node.componentView) ||
        node.componentView === 'RNSScreen'
      ) {
        fields.push({
          field: OP_FIELD.MASKS_TO_BOUNDS.id,
          value: { type: OP_VT.U32, value: 1 },
        });
      } else if (isExistingLayer) {
        fields.push({
          field: OP_FIELD.MASKS_TO_BOUNDS.id,
          value: { type: OP_VT.U32, value: 0 },
        });
      }

      if (isImageView(node.componentView)) {
        fields.push({
          field: OP_FIELD.CONTENTS_GRAVITY.id,
          value: {
            type: OP_VT.U32,
            value: mapResizeModeToGravity(merged.contentFit ?? merged.resizeMode),
          },
        });
      }

      // Serialize linearGradient into binary OPCM OP_FIELD.LINEAR_GRADIENT when present
      const rawLinearGrad =
        (merged.linearGradient && typeof merged.linearGradient === 'object'
          ? (merged.linearGradient as {
              colors?: unknown[];
              stops?: number[];
              start?: [number, number];
              end?: [number, number];
            })
          : null) ??
        (node.componentView === 'ExpoLinearGradient' && Array.isArray(merged.colors)
          ? {
              colors: merged.colors,
              stops: Array.isArray(merged.locations) ? (merged.locations as number[]) : undefined,
              start:
                merged.start && typeof merged.start === 'object'
                  ? ([
                      numOr((merged.start as { x?: unknown }).x, 0.5),
                      numOr((merged.start as { y?: unknown }).y, 0),
                    ] as [number, number])
                  : ([0.5, 0] as [number, number]),
              end:
                merged.end && typeof merged.end === 'object'
                  ? ([
                      numOr((merged.end as { x?: unknown }).x, 0.5),
                      numOr((merged.end as { y?: unknown }).y, 1),
                    ] as [number, number])
                  : ([0.5, 1] as [number, number]),
            }
          : null);
      if (rawLinearGrad && Array.isArray(rawLinearGrad.colors) && rawLinearGrad.colors.length >= 2) {
        const rgbaColors = rawLinearGrad.colors
          .map((c) => parseRgbaColor(c))
          .filter((c): c is Rgba => c !== null);
        if (rgbaColors.length >= 2) {
          const stops =
            Array.isArray(rawLinearGrad.stops) && rawLinearGrad.stops.length === rgbaColors.length
              ? rawLinearGrad.stops
              : rgbaColors.map((_, idx) => idx / (rgbaColors.length - 1));
          fields.push({
            field: OP_FIELD.LINEAR_GRADIENT.id,
            value: {
              type: OP_VT.BYTES,
              value: encodeLinearGradient({
                start: rawLinearGrad.start ?? [0.5, 0],
                end: rawLinearGrad.end ?? [0.5, 1],
                colors: rgbaColors,
                stops,
              }),
            },
          });
        }
      }

      // Serialize KeyboardAvoidingView config into binary OPCM OP_FIELD.SEMANTICS
      const rawKbdAvoiding = node.props.keyboardAvoiding as
        | { behavior?: 'height' | 'position' | 'padding'; enabled?: boolean; keyboardVerticalOffset?: number }
        | undefined;
      if (rawKbdAvoiding && typeof rawKbdAvoiding === 'object') {
        const behavior =
          rawKbdAvoiding.behavior === 'height' ||
          rawKbdAvoiding.behavior === 'position' ||
          rawKbdAvoiding.behavior === 'padding'
            ? rawKbdAvoiding.behavior
            : 'padding';
        fields.push({
          field: OP_FIELD.SEMANTICS.id,
          value: {
            type: OP_VT.BYTES,
            value: encodeSemantics({
              role: OP_ROLE.NONE,
              actionTarget: `keyboardAvoiding:${behavior}`,
              boolValue: rawKbdAvoiding.enabled !== false,
              numberValue: numOr(rawKbdAvoiding.keyboardVerticalOffset, 0),
            }),
          },
        });
      }

      ops.push({ op: 'setLayer', id: layerId, fields });

      lastCommittedNodeByLayerId.set(layerId, node);
      lastCommittedMutationVersionByLayerId.set(layerId, nodeMutVer);
      lastCommittedFrameByLayerId.set(layerId, {
        x,
        y,
        w,
        h,
        pageX,
        pageY,
        bx: boundsX,
        by: boundsY,
        opticalDy: textInputOpticalDy,
      });

      // Content payload for text / image / header-config component views
      if (
        isParagraphView(node.componentView) ||
        isTextInputView(node.componentView) ||
        (node.componentView === 'RNSScreenStackHeaderConfig' && typeof merged.title === 'string')
      ) {
        const textStr = extractTextValue(node, merged, node.componentView) ?? '';
        const isShowingPlaceholder =
          isTextInputView(node.componentView) &&
          (merged.__preferPlaceholder === true || (!merged.value && !merged.defaultValue)) &&
          typeof merged.placeholder === 'string';
        const textColor =
          parseRgbaColor(
            isShowingPlaceholder
              ? merged.__placeholderColor ?? merged.placeholderTextColor ?? merged.color
              : merged.color ?? merged.titleColor ?? merged.fill,
          ) ?? ([0, 0, 0, 1] as Rgba);
        const defaultFontSize =
          node.componentView === 'RNSScreenStackHeaderConfig'
            ? 17
            : isTextInputView(node.componentView)
              ? 15
              : 14;
        const fontSize = numOr(merged.fontSize ?? merged.titleFontSize, defaultFontSize);
        const fontFamily =
          typeof merged.fontFamily === 'string'
            ? merged.fontFamily
            : typeof merged.titleFontFamily === 'string'
              ? merged.titleFontFamily
              : '';
        const fontWeight = mapFontWeightToUiKit(merged.fontWeight ?? merged.titleFontWeight);
        const lineHeight = numOr(merged.lineHeight, 0);
        const isSingleLineInput =
          isTextInputView(node.componentView) && merged.multiline !== true;
        const numberOfLines = isSingleLineInput
          ? 1
          : Math.max(0, Math.floor(numOr(merged.numberOfLines, 0)));

        const baseRun = {
          fontFamily,
          fontSize,
          fontWeight,
          fontTraits: 0,
          color: textColor,
          kern: numOr(merged.letterSpacing, 0),
          underlineStyle: 0,
          strikethroughStyle: 0,
          baselineOffset: 0,
        };
        const runs: CommitText['runs'] = [];
        const collectRuns = (childNode: FabricNodeHandle, inherited: typeof baseRun): void => {
          const childStyle = flattenStyle(childNode.props.style);
          const childMerged: Record<string, unknown> = { ...childNode.props, ...childStyle };
          const nextStyle: typeof baseRun = {
            fontFamily:
              typeof childMerged.fontFamily === 'string'
                ? childMerged.fontFamily
                : inherited.fontFamily,
            fontSize:
              typeof childMerged.fontSize === 'number'
                ? childMerged.fontSize
                : inherited.fontSize,
            fontWeight:
              childMerged.fontWeight !== undefined
                ? mapFontWeightToUiKit(childMerged.fontWeight)
                : inherited.fontWeight,
            fontTraits: inherited.fontTraits,
            color: parseRgbaColor(childMerged.color) ?? inherited.color,
            kern:
              typeof childMerged.letterSpacing === 'number'
                ? childMerged.letterSpacing
                : inherited.kern,
            underlineStyle: inherited.underlineStyle,
            strikethroughStyle: inherited.strikethroughStyle,
            baselineOffset: inherited.baselineOffset,
          };
          if (typeof childNode.props.text === 'string' && childNode.props.text.length > 0) {
            runs.push({ text: childNode.props.text, ...nextStyle });
            return;
          }
          if (typeof childNode.props.children === 'string' && childNode.props.children.length > 0) {
            runs.push({ text: childNode.props.children, ...nextStyle });
            return;
          }
          if (typeof childNode.props.children === 'number') {
            runs.push({ text: String(childNode.props.children), ...nextStyle });
            return;
          }
          for (const grand of childNode.children) {
            collectRuns(grand, nextStyle);
          }
        };
        if (isParagraphView(node.componentView) && entry.foldedTextChildren.length > 0) {
          for (const folded of entry.foldedTextChildren) {
            collectRuns(folded, baseRun);
          }
        }
        if (runs.length === 0) {
          runs.push({ text: textStr, ...baseRun });
        }

        const commitText: CommitText = {
          alignment: mapTextAlign(merged.textAlign),
          lineBreakMode: isSingleLineInput
            ? OP_LINE_BREAK.CLIP
            : numberOfLines > 0
              ? OP_LINE_BREAK.TRUNCATE_TAIL
              : OP_LINE_BREAK.WORD_WRAP,
          numberOfLines,
          lineSpacing: 0,
          minimumLineHeight: lineHeight,
          maximumLineHeight: lineHeight,
          lineHeightMultiple: 0,
          runs,
        };

        let contentSig = `T|${commitText.alignment}|${commitText.lineBreakMode}|${numberOfLines}|${lineHeight}`;
        for (let r = 0; r < runs.length; r++) {
          const run = runs[r]!;
          contentSig += `|${run.text.length}:${run.text}|${run.fontFamily}|${run.fontSize}|${run.fontWeight}|${run.kern}|${run.color[0]},${run.color[1]},${run.color[2]},${run.color[3]}`;
        }
        if (!isExistingLayer || lastContentSigByLayerId.get(layerId) !== contentSig) {
          ops.push({
            op: 'setContent',
            id: layerId,
            content: { kind: OP_CONTENT.TEXT, text: commitText },
          });
          lastContentSigByLayerId.set(layerId, contentSig);
        }
      } else if (isImageView(node.componentView)) {
        const uri = extractImageSourceUri(merged);
        if (uri) {
          const imageId = registerImageUri(uri);
          const tint = parseRgbaColor(merged.tintColor);
          const tintVal: Rgba = tint ?? [0, 0, 0, 0];
          const renderingMode = tint
            ? OP_IMAGE_RENDERING.TEMPLATE
            : OP_IMAGE_RENDERING.ORIGINAL;
          const contentSig = `I|${imageId}|${renderingMode}|${tintVal[0]},${tintVal[1]},${tintVal[2]},${tintVal[3]}`;
          if (!isExistingLayer || lastContentSigByLayerId.get(layerId) !== contentSig) {
            ops.push({
              op: 'setContent',
              id: layerId,
              content: {
                kind: OP_CONTENT.IMAGE,
                imageId,
                renderingMode,
                tint: tintVal,
              },
            });
            lastContentSigByLayerId.set(layerId, contentSig);
          }
        }
      }
    }

    const childCount = entry.childEntries.length;
    if (childCount === 0) {
      if (lastChildrenByParentLayerId.has(layerId)) {
        lastChildrenByParentLayerId.delete(layerId);
      }
      return;
    }

    const childLayouts = entry.hasScrollContentWrapper
      ? (layoutNode?.children?.[0]?.children ?? [])
      : (layoutNode?.children ?? []);

    const prevChildIds = lastChildrenByParentLayerId.get(layerId);
    let firstDiff = 0;
    if (prevChildIds) {
      const common = Math.min(prevChildIds.length, childCount);
      while (
        firstDiff < common &&
        prevChildIds[firstDiff] === ensureLayerIdForTag(entry.childEntries[firstDiff]!.node.reactTag)
      ) {
        firstDiff++;
      }
    }
    const childrenChanged =
      !prevChildIds || prevChildIds.length !== childCount || firstDiff < childCount;
    const nextChildIds = childrenChanged ? new Array<number>(childCount) : null;

    for (let i = 0; i < childCount; i++) {
      const childEntry = entry.childEntries[i]!;
      if (nextChildIds) {
        nextChildIds[i] = ensureLayerIdForTag(childEntry.node.reactTag);
      }
      emitShadowEntryOps(
        childEntry,
        childLayouts[i] ?? null,
        layerId,
        pageX,
        pageY,
        i,
        nextMountedLayers,
        nextCommittedTags,
        ops,
        i >= firstDiff,
      );
    }
    if (nextChildIds) {
      lastChildrenByParentLayerId.set(layerId, nextChildIds);
    }
  };

  const mergeClonedProps = (
    oldProps: Record<string, unknown>,
    newProps?: Record<string, unknown> | null,
  ): Record<string, unknown> => {
    const merged: Record<string, unknown> = { ...oldProps };
    if (!newProps) return merged;
    for (const [key, value] of Object.entries(newProps)) {
      if (value === undefined) {
        delete merged[key];
      } else if (
        key === 'style' &&
        value !== null &&
        typeof value === 'object' &&
        !Array.isArray(value)
      ) {
        const nextStyle: Record<string, unknown> = {};
        for (const [sk, sv] of Object.entries(value as Record<string, unknown>)) {
          if (sv !== undefined) {
            nextStyle[sk] = sv;
          }
        }
        merged.style = nextStyle;
      } else {
        merged[key] = value;
      }
    }
    return merged;
  };

  const nativeFabricUIManager: NativeFabricUIManager = {
    createNode(reactTag, viewName, rootTag, props, eventTarget) {
      const clonedProps = props ? { ...props } : {};
      return {
        reactTag,
        viewName,
        componentView: resolveFabricComponentView(viewName),
        rootTag,
        props: clonedProps,
        eventTarget: eventTarget ?? null,
        children: [],
        _pointerEvents: computePointerEvents(clonedProps),
      };
    },

    cloneNode(node) {
      return {
        ...node,
        props: { ...node.props },
        children: [...node.children],
        _pointerEvents: node._pointerEvents ?? computePointerEvents(node.props),
        _mutationVersion: 0,
      };
    },

    cloneNodeWithNewChildren(node) {
      return {
        ...node,
        props: { ...node.props },
        children: [],
        _pointerEvents: node._pointerEvents ?? computePointerEvents(node.props),
        _mutationVersion: 0,
      };
    },

    cloneNodeWithNewProps(node, newProps) {
      const mergedProps = mergeClonedProps(node.props, newProps);
      return {
        ...node,
        props: mergedProps,
        children: [...node.children],
        _pointerEvents: computePointerEvents(mergedProps),
        _mutationVersion: 0,
      };
    },

    cloneNodeWithNewChildrenAndProps(node, newProps) {
      const mergedProps = mergeClonedProps(node.props, newProps);
      return {
        ...node,
        props: mergedProps,
        children: [],
        _pointerEvents: computePointerEvents(mergedProps),
        _mutationVersion: 0,
      };
    },

    appendChild(parentNode, childNode) {
      parentNode.children.push(childNode);
      if (shadowSceneBuildCache.has(parentNode)) {
        invalidateFabricNodeHandle(parentNode);
      }
    },

    createChildSet(rootTag) {
      return { rootTag, children: [] };
    },

    appendChildToSet(childSet, childNode) {
      childSet.children.push(childNode);
    },

    completeRoot(rootTag, newChildSet) {
      const children = Array.isArray(newChildSet) ? newChildSet : newChildSet.children;
      const ops: CommitOp[] = [];
      const prevRootLayers = mountedLayerIdsByRoot.get(rootTag) ?? new Set<number>();
      const prevRootTags = mountedTagsByRoot.get(rootTag) ?? new Set<number>();
      const nextRootLayers = new Set<number>();
      const nextRootTags = new Set<number>();

      // Empty child set = full root teardown (zero leaked Fabric node IDs)
      if (children.length === 0) {
        for (const oldLayerId of prevRootLayers) {
          if (mountedLayerIds.has(oldLayerId)) {
            ops.push({ op: 'destroy', id: oldLayerId });
          }
          const oldTag = layerIdToTag.get(oldLayerId);
          if (oldTag !== undefined) {
            purgeTag(oldTag);
          } else {
            mountedLayerIds.delete(oldLayerId);
            mountedViewTypeByLayerId.delete(oldLayerId);
            purgeLayerCaches(oldLayerId);
          }
        }
        for (const oldTag of prevRootTags) {
          purgeTag(oldTag);
        }
        rootLayerIdByRootTag.delete(rootTag);
        mountedLayerIdsByRoot.delete(rootTag);
        mountedTagsByRoot.delete(rootTag);

        emitCommitBytes(ops);
        return;
      }

      const layoutViewport = { x: 0, y: 0, width: viewport.width, height: viewport.height };
      const initialSafeArea: SafeAreaEdges = { ...safeAreaInsets };
      const rootContextKey = makeShadowContextKey(
        viewport,
        initialSafeArea,
        options.deviceId,
        'card',
        fabricNodeMutationEpoch,
      );

      // If the single top-level child is already an explicit RCTRootComponentView, use it as root.
      // Otherwise ensure an implicit OP_KIND.ROOT layer for `rootTag`.
      const singleExplicitRoot =
        children.length === 1 && children[0]!.componentView === 'RCTRootComponentView'
          ? children[0]!
          : null;

      if (singleExplicitRoot) {
        const built = buildShadowSceneInput(
          singleExplicitRoot,
          viewport,
          initialSafeArea,
          true,
          options.deviceId,
          'card',
          rootContextKey,
        );
        const laidOut = layoutShadowTree(built.input, built.entry, layoutViewport);
        emitShadowEntryOps(
          built.entry,
          laidOut,
          null,
          0,
          0,
          0,
          nextRootLayers,
          nextRootTags,
          ops,
          false,
        );
        rootLayerIdByRootTag.set(rootTag, ensureLayerIdForTag(singleExplicitRoot.reactTag));
      } else {
        const rootLayerId = ensureLayerIdForTag(rootTag);
        rootLayerIdByRootTag.set(rootTag, rootLayerId);
        nextRootLayers.add(rootLayerId);
        nextRootTags.add(rootTag);
        mountedViewTypeByLayerId.set(rootLayerId, 'RCTRootComponentView');
        layoutMetricsByTag.set(rootTag, {
          x: 0,
          y: 0,
          width: viewport.width,
          height: viewport.height,
          pageX: 0,
          pageY: 0,
        });

        if (!mountedLayerIds.has(rootLayerId)) {
          ops.push({ op: 'create', id: rootLayerId, kind: OP_KIND.ROOT });
          ops.push({
            op: 'setLayer',
            id: rootLayerId,
            fields: [
              {
                field: OP_FIELD.BOUNDS.id,
                value: { type: OP_VT.RECT, value: [0, 0, viewport.width, viewport.height] },
              },
              {
                field: OP_FIELD.POSITION.id,
                value: {
                  type: OP_VT.VEC2,
                  value: [viewport.width * 0.5, viewport.height * 0.5],
                },
              },
            ],
          });
          mountedLayerIds.add(rootLayerId);
        }

        // Build Yoga ShadowTree rooted at the implicit root container
        const builtChildren = children.map((child) =>
          buildShadowSceneInput(
            child,
            viewport,
            initialSafeArea,
            false,
            options.deviceId,
            'card',
            rootContextKey,
          ),
        );
        const rootInput: SceneNodeInput = {
          type: 'View',
          style: {
            width: viewport.width,
            height: viewport.height,
            flexDirection: 'column',
          },
          children: builtChildren.map((b) => b.input),
        };
        const syntheticEntry: ShadowLayoutEntry = {
          node: {
            reactTag: rootTag,
            viewName: 'RCTRootComponentView',
            componentView: 'RCTRootComponentView',
            rootTag,
            props: {},
            eventTarget: null,
            children: [],
          },
          foldedTextChildren: [],
          childEntries: builtChildren.map((b) => b.entry),
          hasSafeAreaOverlapSubtree: builtChildren.some((b) => b.entry.hasSafeAreaOverlapSubtree) || undefined,
        };
        const laidOutRoot = layoutShadowTree(rootInput, syntheticEntry, layoutViewport);

        const prevRootChildIds = lastChildrenByParentLayerId.get(rootLayerId);
        let rootFirstDiff = 0;
        if (prevRootChildIds) {
          const common = Math.min(prevRootChildIds.length, builtChildren.length);
          while (
            rootFirstDiff < common &&
            prevRootChildIds[rootFirstDiff] ===
              ensureLayerIdForTag(builtChildren[rootFirstDiff]!.entry.node.reactTag)
          ) {
            rootFirstDiff++;
          }
        }
        const rootChildrenChanged =
          !prevRootChildIds ||
          prevRootChildIds.length !== builtChildren.length ||
          rootFirstDiff < builtChildren.length;
        const nextRootChildIds = rootChildrenChanged
          ? new Array<number>(builtChildren.length)
          : null;

        for (let i = 0; i < builtChildren.length; i++) {
          const builtChild = builtChildren[i]!;
          if (nextRootChildIds) {
            nextRootChildIds[i] = ensureLayerIdForTag(builtChild.entry.node.reactTag);
          }
          emitShadowEntryOps(
            builtChild.entry,
            laidOutRoot.children[i] ?? null,
            rootLayerId,
            0,
            0,
            i,
            nextRootLayers,
            nextRootTags,
            ops,
            i >= rootFirstDiff,
          );
        }
        if (nextRootChildIds) {
          lastChildrenByParentLayerId.set(rootLayerId, nextRootChildIds);
        }
      }

      // Destroy layers removed from this root's committed tree & purge orphaned tags
      for (const existingLayerId of prevRootLayers) {
        if (!nextRootLayers.has(existingLayerId)) {
          if (mountedLayerIds.has(existingLayerId)) {
            ops.push({ op: 'destroy', id: existingLayerId });
          }
          const oldTag = layerIdToTag.get(existingLayerId);
          if (oldTag !== undefined && !nextRootTags.has(oldTag)) {
            purgeTag(oldTag);
          } else {
            mountedLayerIds.delete(existingLayerId);
            mountedViewTypeByLayerId.delete(existingLayerId);
            purgeLayerCaches(existingLayerId);
          }
        }
      }
      for (const existingTag of prevRootTags) {
        if (!nextRootTags.has(existingTag)) {
          purgeTag(existingTag);
        }
      }

      mountedLayerIdsByRoot.set(rootTag, nextRootLayers);
      mountedTagsByRoot.set(rootTag, nextRootTags);

      emitCommitBytes(ops);
    },

    registerEventHandler(handler) {
      eventHandler = handler;
    },

    dispatchCommand(nodeOrTag, commandName, args) {
      const reactTag = resolveTagFromNodeOrTag(nodeOrTag);
      if (reactTag === null) return;
      const shadowNode = mountedShadowNodesByTag.get(reactTag);
      if (!shadowNode) return;

      const record: FabricCommandRecord = {
        reactTag,
        viewName: shadowNode.viewName,
        commandName,
        args: Array.isArray(args) ? [...args] : [],
      };
      dispatchedCommands.push(record);

      // Handle built-in ScrollView scrollTo command directly on committed bounds
      if (
        isScrollView(shadowNode.componentView) &&
        commandName === 'scrollTo' &&
        record.args.length >= 2
      ) {
        const layerId = tagToLayerId.get(reactTag);
        const metrics = layoutMetricsByTag.get(reactTag);
        if (layerId !== undefined && metrics) {
          const sx = numOr(record.args[0], 0);
          const sy = numOr(record.args[1], 0);
          const prevFrame = lastCommittedFrameByLayerId.get(layerId);
          if (prevFrame) {
            prevFrame.bx = sx;
            prevFrame.by = sy;
          }
          emitCommitBytes([
            {
              op: 'setLayer',
              id: layerId,
              fields: [
                {
                  field: OP_FIELD.BOUNDS.id,
                  value: { type: OP_VT.RECT, value: [sx, sy, metrics.width, metrics.height] },
                },
              ],
            },
          ]);
        }
      }

      options.onCommand?.(record);
    },

    measure(nodeOrTag, callback) {
      if (typeof callback !== 'function') return;
      const reactTag = resolveTagFromNodeOrTag(nodeOrTag);
      if (reactTag === null) return;
      const metrics = layoutMetricsByTag.get(reactTag);
      if (!metrics) return;
      callback(
        metrics.x,
        metrics.y,
        metrics.width,
        metrics.height,
        metrics.pageX,
        metrics.pageY,
      );
    },

    measureInWindow(nodeOrTag, callback) {
      if (typeof callback !== 'function') return;
      const reactTag = resolveTagFromNodeOrTag(nodeOrTag);
      if (reactTag === null) return;
      const metrics = layoutMetricsByTag.get(reactTag);
      if (!metrics) return;
      callback(metrics.pageX, metrics.pageY, metrics.width, metrics.height);
    },

    measureLayout(nodeOrTag, relativeToNodeOrTag, onFail, onSuccess) {
      const reactTag = resolveTagFromNodeOrTag(nodeOrTag);
      const relativeTag = resolveTagFromNodeOrTag(relativeToNodeOrTag);
      if (reactTag === null || relativeTag === null) {
        onFail?.();
        return;
      }
      const nodeMetrics = layoutMetricsByTag.get(reactTag);
      const relativeMetrics = layoutMetricsByTag.get(relativeTag);
      if (!nodeMetrics || !relativeMetrics) {
        onFail?.();
        return;
      }
      const left = roundCoord(nodeMetrics.pageX - relativeMetrics.pageX);
      const top = roundCoord(nodeMetrics.pageY - relativeMetrics.pageY);
      onSuccess?.(left, top, nodeMetrics.width, nodeMetrics.height);
    },

    setJSResponder(nodeOrTag, blockNativeResponder = false) {
      const reactTag = resolveTagFromNodeOrTag(nodeOrTag);
      if (reactTag === null || !mountedShadowNodesByTag.has(reactTag)) {
        jsResponder = null;
        return;
      }
      jsResponder = { reactTag, blockNativeResponder: Boolean(blockNativeResponder) };
    },

    setIsJSResponder(nodeOrTag, isJSResponder, blockNativeResponder = false) {
      if (!isJSResponder) {
        const reactTag = resolveTagFromNodeOrTag(nodeOrTag);
        if (reactTag === null || jsResponder?.reactTag === reactTag) {
          jsResponder = null;
        }
        return;
      }
      nativeFabricUIManager.setJSResponder(nodeOrTag, blockNativeResponder);
    },

    clearJSResponder() {
      jsResponder = null;
    },

    findShadowNodeByTag_DEPRECATED(reactTag) {
      return mountedShadowNodesByTag.get(reactTag) ?? null;
    },

    sendAccessibilityEvent(nodeOrTag, eventType) {
      const reactTag = resolveTagFromNodeOrTag(nodeOrTag);
      if (reactTag === null) return;
      const shadowNode = mountedShadowNodesByTag.get(reactTag);
      if (!shadowNode) return;
      dispatchedCommands.push({
        reactTag,
        viewName: shadowNode.viewName,
        commandName: `accessibility:${eventType}`,
        args: [eventType],
      });
    },

    unstable_DiscreteEventPriority: 1,
    unstable_getCurrentEventPriority() {
      return 1;
    },
  };

  // ============================================================================
  // Live Compositor / UIKit Presentation Layer Hit-Testing & Event Back-Channel
  // ============================================================================

  type Affine2D = readonly [number, number, number, number, number, number];
  const IDENTITY_AFFINE_2D: Affine2D = [1, 0, 0, 1, 0, 0];

  const concatAffine2D = (first: Affine2D, second: Affine2D): Affine2D => {
    const [a1, b1, c1, d1, tx1, ty1] = first;
    const [a2, b2, c2, d2, tx2, ty2] = second;
    return [
      a2 * a1 + c2 * b1,
      b2 * a1 + d2 * b1,
      a2 * c1 + c2 * d1,
      b2 * c1 + d2 * d1,
      a2 * tx1 + c2 * ty1 + tx2,
      b2 * tx1 + d2 * ty1 + ty2,
    ];
  };

  interface MutableHitResult {
    reactTag: number;
    layerId: number;
    viewName: string;
    componentView: FabricComponentViewName;
    instanceHandle: unknown;
    pageX: number;
    pageY: number;
    locationX: number;
    locationY: number;
    frame: { x: number; y: number; width: number; height: number };
    ancestorTags: number[];
  }

  const hitGeomBuf = new Float64Array(15);

  const hitTestLayerRecursive = (
    layerId: number,
    sx: number,
    sy: number,
    pageX: number,
    pageY: number,
    worldFromSuper: Affine2D,
    time: number,
  ): MutableHitResult | null => {
    const childCount = applier.readHitTestLayer(layerId, time, hitGeomBuf);
    if (childCount < 0) return null;

    const reactTag = layerIdToTag.get(layerId);
    const shadowNode = reactTag !== undefined ? mountedShadowNodesByTag.get(reactTag) : undefined;
    const pointerEvents = resolvePointerEvents(shadowNode);
    if (pointerEvents === 'none') return null;

    const bx = hitGeomBuf[0]!;
    const by = hitGeomBuf[1]!;
    const w = hitGeomBuf[2]!;
    const h = hitGeomBuf[3]!;
    const posX = hitGeomBuf[4]!;
    const posY = hitGeomBuf[5]!;
    const anchorX = hitGeomBuf[6]!;
    const anchorY = hitGeomBuf[7]!;
    const masksToBounds = hitGeomBuf[8]!;
    const m0 = hitGeomBuf[9]!;
    const m1 = hitGeomBuf[10]!;
    const m4 = hitGeomBuf[11]!;
    const m5 = hitGeomBuf[12]!;
    const m12 = hitGeomBuf[13]!;
    const m13 = hitGeomBuf[14]!;

    const ax = anchorX * w;
    const ay = anchorY * h;
    const isIdentityTransform =
      m0 === 1 && m1 === 0 && m4 === 0 && m5 === 1 && m12 === 0 && m13 === 0;

    let lx: number;
    let ly: number;
    if (isIdentityTransform) {
      // Untransformed AABB fast path (no determinant or division)
      lx = sx - posX + ax + bx;
      ly = sy - posY + ay + by;
    } else {
      // Invert row-vector CATransform3D from superlayer coordinates into local bounds coordinates
      const det = m0 * m5 - m1 * m4;
      if (Math.abs(det) < 1e-9) return null;

      const dx = sx - posX - m12;
      const dy = sy - posY - m13;
      const cx = (dx * m5 - dy * m4) / det;
      const cy = (-dx * m1 + dy * m0) / det;
      lx = cx + ax + bx;
      ly = cy + ay + by;
    }

    const inside = w > 0 && h > 0 && lx >= bx && lx <= bx + w && ly >= by && ly <= by + h;
    if (masksToBounds !== 0 && !inside) return null;

    const canHitChildren = pointerEvents !== 'box-only' && childCount > 0;
    if (!canHitChildren && (!inside || pointerEvents === 'box-none' || reactTag === undefined)) {
      return null;
    }

    // Compose local-bounds -> superlayer -> root affine transform
    const ox = -(bx + ax);
    const oy = -(by + ay);
    let worldFromLocal: Affine2D;
    if (
      isIdentityTransform &&
      worldFromSuper[0] === 1 &&
      worldFromSuper[1] === 0 &&
      worldFromSuper[2] === 0 &&
      worldFromSuper[3] === 1
    ) {
      worldFromLocal = [
        1,
        0,
        0,
        1,
        ox + posX + worldFromSuper[4],
        oy + posY + worldFromSuper[5],
      ];
    } else {
      const localToSuper: Affine2D = [
        m0,
        m1,
        m4,
        m5,
        ox * m0 + oy * m4 + m12 + posX,
        ox * m1 + oy * m5 + m13 + posY,
      ];
      worldFromLocal = concatAffine2D(localToSuper, worldFromSuper);
    }

    // Hit-test children front-to-back (higher zPosition first, then later sibling index first)
    if (canHitChildren) {
      if (childCount === 1) {
        const childHit = hitTestLayerRecursive(
          applier.childIdAt(layerId, 0),
          lx,
          ly,
          pageX,
          pageY,
          worldFromLocal,
          time,
        );
        if (childHit !== null) {
          if (reactTag !== undefined) {
            childHit.ancestorTags.push(reactTag);
          }
          return childHit;
        }
      } else {
        let hasNonZeroZ = false;
        for (let i = 0; i < childCount; i++) {
          if (applier.presentationZPosition(applier.childIdAt(layerId, i), time) !== 0) {
            hasNonZeroZ = true;
            break;
          }
        }
        if (!hasNonZeroZ) {
          for (let i = childCount - 1; i >= 0; i--) {
            const childHit = hitTestLayerRecursive(
              applier.childIdAt(layerId, i),
              lx,
              ly,
              pageX,
              pageY,
              worldFromLocal,
              time,
            );
            if (childHit !== null) {
              if (reactTag !== undefined) {
                childHit.ancestorTags.push(reactTag);
              }
              return childHit;
            }
          }
        } else {
          const ordered: Array<{ id: number; idx: number; z: number }> = new Array(childCount);
          for (let i = 0; i < childCount; i++) {
            const cid = applier.childIdAt(layerId, i);
            ordered[i] = {
              id: cid,
              idx: i,
              z: applier.presentationZPosition(cid, time),
            };
          }
          ordered.sort((a, b) => (b.z !== a.z ? b.z - a.z : b.idx - a.idx));

          for (let i = 0; i < childCount; i++) {
            const childHit = hitTestLayerRecursive(
              ordered[i]!.id,
              lx,
              ly,
              pageX,
              pageY,
              worldFromLocal,
              time,
            );
            if (childHit !== null) {
              if (reactTag !== undefined) {
                childHit.ancestorTags.push(reactTag);
              }
              return childHit;
            }
          }
        }
      }
    }

    if (pointerEvents === 'box-none' || !inside || reactTag === undefined) {
      return null;
    }

    // Compute live presentation-layer bounding box in window/root coordinates
    const [wa, wb, wc, wd, wtx, wty] = worldFromLocal;
    let minX: number;
    let minY: number;
    let maxX: number;
    let maxY: number;
    if (wa === 1 && wb === 0 && wc === 0 && wd === 1) {
      minX = bx + wtx;
      minY = by + wty;
      maxX = minX + w;
      maxY = minY + h;
    } else {
      minX = Infinity;
      minY = Infinity;
      maxX = -Infinity;
      maxY = -Infinity;
      const x1 = bx + w;
      const y1 = by + h;
      const r0x = wa * bx + wc * by + wtx;
      const r0y = wb * bx + wd * by + wty;
      const r1x = wa * x1 + wc * by + wtx;
      const r1y = wb * x1 + wd * by + wty;
      const r2x = wa * bx + wc * y1 + wtx;
      const r2y = wb * bx + wd * y1 + wty;
      const r3x = wa * x1 + wc * y1 + wtx;
      const r3y = wb * x1 + wd * y1 + wty;
      minX = Math.min(r0x, r1x, r2x, r3x);
      minY = Math.min(r0y, r1y, r2y, r3y);
      maxX = Math.max(r0x, r1x, r2x, r3x);
      maxY = Math.max(r0y, r1y, r2y, r3y);
    }

    return {
      reactTag,
      layerId,
      viewName: shadowNode?.viewName ?? 'RCTRootComponentView',
      componentView: shadowNode?.componentView ?? 'RCTRootComponentView',
      instanceHandle: shadowNode?.eventTarget ?? shadowNode ?? null,
      pageX: roundCoord(pageX),
      pageY: roundCoord(pageY),
      locationX: roundCoord(lx - bx),
      locationY: roundCoord(ly - by),
      frame: {
        x: roundCoord(minX),
        y: roundCoord(minY),
        width: roundCoord(maxX - minX),
        height: roundCoord(maxY - minY),
      },
      ancestorTags: [reactTag],
    };
  };

  const hitTest = (
    x: number,
    y: number,
    hitOptions: FabricHitTestOptions = {},
  ): FabricHitTestResult | null => {
    const time = hitOptions.time ?? 0;
    const rootLayerId =
      hitOptions.rootTag !== undefined
        ? rootLayerIdByRootTag.get(hitOptions.rootTag) ?? null
        : applier.rootId();
    if (rootLayerId === null) return null;
    return hitTestLayerRecursive(rootLayerId, x, y, x, y, IDENTITY_AFFINE_2D, time);
  };

  const getPropsRecordForNode = (node: FabricNodeHandle | undefined): Record<string, unknown> | null => {
    if (!node) return null;
    const et = node.eventTarget;
    if (et && typeof et === 'object' && 'props' in et) {
      const etProps = (et as { props?: unknown }).props;
      if (etProps && typeof etProps === 'object') {
        return etProps as Record<string, unknown>;
      }
    }
    return node.props;
  };

  const EVENT_PROP_CANDIDATES: Readonly<Record<string, readonly string[]>> = {
    topPress: ['onPress', 'onPressIn', 'onPressOut'],
    topLongPress: ['onLongPress'],
    topTouchStart: ['onTouchStart', 'onPressIn'],
    topTouchMove: ['onTouchMove'],
    topTouchEnd: ['onTouchEnd', 'onPressOut'],
    topTouchCancel: ['onTouchCancel'],
    topScroll: ['onScroll'],
    topChangeText: ['onChangeText', 'onChange'],
  };

  const resolveDispatchTargetTag = (
    hit: FabricHitTestResult,
    topLevelType: string,
    preferredKind?: 'scroll' | 'textInput',
  ): { targetTag: number; shadowNode: FabricNodeHandle | undefined; instanceHandle: unknown } => {
    const propNames = EVENT_PROP_CANDIDATES[topLevelType] ?? [];

    // 1. Prefer nearest ancestor (starting from hit target) that declares the matching JS handler
    if (propNames.length > 0) {
      for (const tag of hit.ancestorTags) {
        const node = mountedShadowNodesByTag.get(tag);
        const props = getPropsRecordForNode(node);
        if (props && propNames.some((p) => typeof props[p] === 'function')) {
          return {
            targetTag: tag,
            shadowNode: node,
            instanceHandle: node?.eventTarget ?? node ?? null,
          };
        }
      }
    }

    // 2. For specialized native views (ScrollView / TextInput), walk up to the enclosing view
    if (preferredKind === 'scroll') {
      for (const tag of hit.ancestorTags) {
        const node = mountedShadowNodesByTag.get(tag);
        if (node && isScrollView(node.componentView)) {
          return {
            targetTag: tag,
            shadowNode: node,
            instanceHandle: node.eventTarget ?? node,
          };
        }
      }
    } else if (preferredKind === 'textInput') {
      for (const tag of hit.ancestorTags) {
        const node = mountedShadowNodesByTag.get(tag);
        if (node && isTextInputView(node.componentView)) {
          return {
            targetTag: tag,
            shadowNode: node,
            instanceHandle: node.eventTarget ?? node,
          };
        }
      }
    }

    // 3. Fallback directly to the deepest hit-tested Fabric node & instanceHandle
    const node = mountedShadowNodesByTag.get(hit.reactTag);
    return {
      targetTag: hit.reactTag,
      shadowNode: node,
      instanceHandle: hit.instanceHandle,
    };
  };

  let textInputEventCount = 0;

  const buildTouchPayload = (
    hit: FabricHitTestResult,
    targetTag: number,
    touchOptions: FabricTouchEventOptions = {},
  ): Record<string, unknown> => {
    const identifier = touchOptions.identifier ?? 1;
    const timestamp = touchOptions.timestamp ?? Date.now();
    const touchPoint = {
      target: targetTag,
      identifier,
      pageX: hit.pageX,
      pageY: hit.pageY,
      locationX: hit.locationX,
      locationY: hit.locationY,
      timestamp,
    };
    return {
      ...touchPoint,
      touches: [touchPoint],
      changedTouches: [touchPoint],
      nativeEvent: {
        ...touchPoint,
        touches: [touchPoint],
        changedTouches: [touchPoint],
      },
    };
  };

  const eventEmitter: FabricEventEmitter = {
    dispatchEvent(eventTarget, type, payload) {
      if (!eventHandler) return false;
      eventHandler(eventTarget, type, payload);
      return true;
    },
    receiveEvent(reactTag, topLevelType, payload) {
      if (!eventHandler) return false;
      const shadowNode = mountedShadowNodesByTag.get(reactTag);
      if (!shadowNode) return false;
      eventHandler(shadowNode.eventTarget ?? shadowNode, topLevelType, payload);
      return true;
    },
    hitTest(x, y, hitOptions) {
      return hitTest(x, y, hitOptions);
    },
    dispatchEventByHitTest(x, y, topLevelType, payload, hitOptions) {
      const hit = hitTest(x, y, hitOptions);
      if (!hit) return null;
      const preferredKind =
        topLevelType === 'topScroll'
          ? 'scroll'
          : topLevelType === 'topChangeText'
            ? 'textInput'
            : undefined;
      const { targetTag, instanceHandle } = resolveDispatchTargetTag(
        hit,
        topLevelType,
        preferredKind,
      );
      const dispatched = eventEmitter.dispatchEvent(instanceHandle, topLevelType, payload);
      return {
        hit,
        targetTag,
        instanceHandle,
        eventType: topLevelType,
        dispatched,
        dispatchedEvents: dispatched ? [topLevelType] : [],
        payload,
      };
    },
    hasHandler() {
      return eventHandler !== null;
    },
  };

  const dispatchTouchAt = (
    phase: FabricTouchPhase,
    x: number,
    y: number,
    touchOptions: FabricTouchEventOptions = {},
  ): FabricDispatchedEventResult | null => {
    const hit = hitTest(x, y, touchOptions);
    if (!hit) return null;
    const eventType =
      phase === 'start'
        ? 'topTouchStart'
        : phase === 'move'
          ? 'topTouchMove'
          : phase === 'end'
            ? 'topTouchEnd'
            : 'topTouchCancel';
    const { targetTag, instanceHandle } = resolveDispatchTargetTag(hit, eventType);
    const payload = buildTouchPayload(hit, targetTag, touchOptions);
    const dispatched = eventEmitter.dispatchEvent(instanceHandle, eventType, payload);
    return {
      hit,
      targetTag,
      instanceHandle,
      eventType,
      dispatched,
      dispatchedEvents: dispatched ? [eventType] : [],
      payload,
    };
  };

  const dispatchTapAt = (
    x: number,
    y: number,
    touchOptions: FabricTouchEventOptions = {},
  ): FabricDispatchedEventResult | null => {
    const hit = hitTest(x, y, touchOptions);
    if (!hit) return null;

    const startTarget = resolveDispatchTargetTag(hit, 'topTouchStart');
    const endTarget = resolveDispatchTargetTag(hit, 'topTouchEnd');
    const pressTarget = resolveDispatchTargetTag(hit, 'topPress');
    const pressProps = getPropsRecordForNode(pressTarget.shadowNode);
    const isDisabled = pressProps?.disabled === true;

    const payload = buildTouchPayload(hit, pressTarget.targetTag, touchOptions);
    const dispatchedEvents: string[] = [];

    if (eventEmitter.dispatchEvent(startTarget.instanceHandle, 'topTouchStart', payload)) {
      dispatchedEvents.push('topTouchStart');
    }
    if (eventEmitter.dispatchEvent(endTarget.instanceHandle, 'topTouchEnd', payload)) {
      dispatchedEvents.push('topTouchEnd');
    }
    if (!isDisabled && eventEmitter.dispatchEvent(pressTarget.instanceHandle, 'topPress', payload)) {
      dispatchedEvents.push('topPress');
    }

    return {
      hit,
      targetTag: pressTarget.targetTag,
      instanceHandle: pressTarget.instanceHandle,
      eventType: 'topPress',
      dispatched: dispatchedEvents.length > 0,
      dispatchedEvents,
      payload,
    };
  };

  const dispatchScrollAt = (
    x: number,
    y: number,
    offset: { x: number; y: number },
    scrollOptions: FabricScrollEventOptions = {},
  ): FabricDispatchedEventResult | null => {
    const hit = hitTest(x, y, scrollOptions);
    if (!hit) return null;

    const { targetTag, shadowNode, instanceHandle } = resolveDispatchTargetTag(
      hit,
      'topScroll',
      'scroll',
    );
    const hasScrollNode =
      (shadowNode && isScrollView(shadowNode.componentView)) ||
      typeof getPropsRecordForNode(shadowNode)?.onScroll === 'function';
    if (!hasScrollNode) return null;

    const layerId = tagToLayerId.get(targetTag);
    const metrics = layoutMetricsByTag.get(targetTag);
    const layoutW = metrics?.width ?? hit.frame.width;
    const layoutH = metrics?.height ?? hit.frame.height;

    // Update live ScrollView CALayer bounds origin so subsequent hit-tests see the scrolled content
    if (layerId !== undefined) {
      const prevFrame = lastCommittedFrameByLayerId.get(layerId);
      if (prevFrame) {
        prevFrame.bx = offset.x;
        prevFrame.by = offset.y;
      }
      emitCommitBytes([
        {
          op: 'setLayer',
          id: layerId,
          fields: [
            {
              field: OP_FIELD.BOUNDS.id,
              value: { type: OP_VT.RECT, value: [offset.x, offset.y, layoutW, layoutH] },
            },
          ],
        },
      ]);
    }

    // Estimate contentSize from direct children layout metrics
    let contentWidth = layoutW;
    let contentHeight = layoutH;
    if (shadowNode) {
      for (const child of shadowNode.children) {
        const cm = layoutMetricsByTag.get(child.reactTag);
        if (cm) {
          contentWidth = Math.max(contentWidth, roundCoord(cm.x + cm.width));
          contentHeight = Math.max(contentHeight, roundCoord(cm.y + cm.height));
        }
      }
    }

    const scrollMetrics = {
      contentOffset: { x: offset.x, y: offset.y },
      contentInset: { top: 0, left: 0, bottom: 0, right: 0 },
      contentSize: { width: contentWidth, height: contentHeight },
      layoutMeasurement: { width: layoutW, height: layoutH },
      zoomScale: 1,
      target: targetTag,
      timestamp: scrollOptions.timestamp ?? Date.now(),
    };
    const payload = {
      ...scrollMetrics,
      nativeEvent: { ...scrollMetrics },
    };

    const dispatched = eventEmitter.dispatchEvent(instanceHandle, 'topScroll', payload);
    return {
      hit,
      targetTag,
      instanceHandle,
      eventType: 'topScroll',
      dispatched,
      dispatchedEvents: dispatched ? ['topScroll'] : [],
      payload,
    };
  };

  const dispatchTextInputAt = (
    x: number,
    y: number,
    text: string,
    inputOptions: FabricTextInputEventOptions = {},
  ): FabricDispatchedEventResult | null => {
    const hit = hitTest(x, y, inputOptions);
    if (!hit) return null;

    const { targetTag, shadowNode, instanceHandle } = resolveDispatchTargetTag(
      hit,
      'topChangeText',
      'textInput',
    );
    const props = getPropsRecordForNode(shadowNode);
    const hasInputNode =
      (shadowNode && isTextInputView(shadowNode.componentView)) ||
      typeof props?.onChangeText === 'function' ||
      typeof props?.onChange === 'function';
    if (!hasInputNode) return null;

    textInputEventCount = inputOptions.eventCount ?? textInputEventCount + 1;
    const payload = {
      text,
      eventCount: textInputEventCount,
      target: targetTag,
      nativeEvent: {
        text,
        eventCount: textInputEventCount,
        target: targetTag,
      },
    };

    const dispatched = eventEmitter.dispatchEvent(instanceHandle, 'topChangeText', payload);
    return {
      hit,
      targetTag,
      instanceHandle,
      eventType: 'topChangeText',
      dispatched,
      dispatchedEvents: dispatched ? ['topChangeText'] : [],
      payload,
    };
  };

  // Install Fabric & Bridgeless globals onto the JSI host globalObject
  globalObject.nativeFabricUIManager = nativeFabricUIManager;
  globalObject.__turboModuleProxy = turboModuleProxy;
  globalObject.FabricEventEmitter = eventEmitter;
  globalObject.RN$Bridgeless = true;

  return {
    applier,
    jsiBridge,
    globalObject,
    nativeFabricUIManager,
    eventEmitter,
    turboModuleProxy,
    registerTurboModule(name, mod) {
      turboModules.set(name, mod);
    },
    bindWasmInstance(instance) {
      jsiBridge.bindInstance(instance);
    },
    async loadWasmModule(wasmBytes, loadOptions) {
      const bytes = wasmBytes instanceof Uint8Array ? wasmBytes : new Uint8Array(wasmBytes);
      const importObject: WebAssembly.Imports = {
        ...jsiBridge.imports,
        ...(loadOptions?.extraImports ?? {}),
      };
      const instantiated = await WebAssembly.instantiate(bytes, importObject);
      const instance =
        'instance' in instantiated
          ? instantiated.instance
          : (instantiated as unknown as WebAssembly.Instance);
      jsiBridge.bindInstance(instance);
      const exports = instance.exports as FabricWasmExports;
      if (typeof exports._initialize === 'function') {
        exports._initialize();
      }
      let initResult: number | null = null;
      if (loadOptions?.callInit !== false && typeof exports.op_jsi_init === 'function') {
        initResult = exports.op_jsi_init();
      }
      return {
        instance,
        exports,
        initResult,
        commitFromWasm(...args: number[]) {
          if (typeof exports.openpeach_scene_commit !== 'function') {
            throw new Error('Loaded Fabric wasm module does not export openpeach_scene_commit');
          }
          const returnedLen = exports.openpeach_scene_commit(...args);
          const ptr =
            typeof exports.openpeach_scene_commit_ptr === 'function'
              ? exports.openpeach_scene_commit_ptr()
              : 0;
          const len =
            typeof exports.openpeach_scene_commit_len === 'function'
              ? exports.openpeach_scene_commit_len()
              : returnedLen;
          if (ptr <= 0 || len <= 0) {
            throw new Error(
              `openpeach_scene_commit produced empty buffer (ptr=${ptr}, len=${len})`,
            );
          }
          const commitCopy = new Uint8Array(exports.memory.buffer, ptr, len).slice();
          lastCommitBytes = commitCopy;
          applier.applyBytes(commitCopy);
          if (options.compositor) {
            options.compositor.commitAndRender(commitCopy, 0, 0, true);
          }
          options.onCommit?.(commitCopy, applier.sequence);
          sequence = Math.max(sequence, applier.sequence);
          commitCount += 1;
          return commitCopy;
        },
      };
    },
    dispatchEvent(eventTarget, type, payload) {
      return eventEmitter.dispatchEvent(eventTarget, type, payload);
    },
    dispatchEventByTag(reactTag, type, payload) {
      return eventEmitter.receiveEvent(reactTag, type, payload);
    },
    hitTest,
    dispatchTouchAt,
    dispatchTapAt,
    dispatchScrollAt,
    dispatchTextInputAt,
    toSceneInput(sceneOptions) {
      const scene = applier.toSceneInput(sceneOptions);
      if (!scene) return null;
      const hydrateKeyboardAvoiding = (n: SceneNodeInput) => {
        const actionTarget = n.semantics?.actionTarget;
        if (typeof actionTarget === 'string' && actionTarget.startsWith('keyboardAvoiding:')) {
          const behavior = actionTarget.slice('keyboardAvoiding:'.length) as
            | 'height'
            | 'position'
            | 'padding';
          n.props = {
            ...(n.props ?? {}),
            keyboardAvoiding: {
              behavior:
                behavior === 'height' || behavior === 'position' || behavior === 'padding'
                  ? behavior
                  : 'padding',
              enabled: n.semantics?.boolValue !== false,
              keyboardVerticalOffset: n.semantics?.numberValue ?? 0,
            },
          };
        }
        if (Array.isArray(n.children)) {
          for (const child of n.children) {
            hydrateKeyboardAvoiding(child);
          }
        }
      };
      hydrateKeyboardAvoiding(scene);
      return scene;
    },
    getLastCommitBytes() {
      return lastCommitBytes;
    },
    getLayerIdForTag(reactTag) {
      return tagToLayerId.get(reactTag);
    },
    getRootLayerIdForRootTag(rootTag) {
      return rootLayerIdByRootTag.get(rootTag);
    },
    getLayoutMetricsForTag(reactTag) {
      return layoutMetricsByTag.get(reactTag) ?? null;
    },
    getJSResponder() {
      return jsResponder;
    },
    getDispatchedCommands() {
      return dispatchedCommands;
    },
    getTrackedTagCount() {
      return tagToLayerId.size;
    },
    commitAnimationOps(ops) {
      for (let i = 0; i < ops.length; i++) {
        const op = ops[i]!;
        if (op.op === 'setLayer') {
          lastCommittedNodeByLayerId.delete(op.id);
          lastCommittedFrameByLayerId.delete(op.id);
        } else if (op.op === 'setContent') {
          lastCommittedNodeByLayerId.delete(op.id);
          lastContentSigByLayerId.delete(op.id);
        } else if (op.op === 'insert') {
          lastChildrenByParentLayerId.delete(op.parent);
          lastParentByLayerId.set(op.id, op.parent);
        } else if (op.op === 'remove') {
          const prevParent = lastParentByLayerId.get(op.id);
          if (prevParent !== undefined && prevParent !== null) {
            lastChildrenByParentLayerId.delete(prevParent);
          }
          lastParentByLayerId.delete(op.id);
        } else if (op.op === 'destroy') {
          purgeLayerCaches(op.id);
        }
      }
      return emitCommitBytes(ops);
    },
    getStats() {
      const mountedViewTypes: Record<string, number> = {};
      for (const viewType of mountedViewTypeByLayerId.values()) {
        mountedViewTypes[viewType] = (mountedViewTypes[viewType] ?? 0) + 1;
      }
      return {
        commitCount,
        sequence: applier.sequence,
        layerCount: applier.layerCount,
        mountedTags: mountedLayerIds.size,
        trackedTagCount: tagToLayerId.size,
        mountedViewTypes,
        jsResponderTag: jsResponder?.reactTag ?? null,
        dispatchedCommandCount: dispatchedCommands.length,
        handleStats: jsiBridge.getHandleStats(),
      };
    },
    reset() {
      const destroyOps: CommitOp[] = [];
      for (const id of Array.from(mountedLayerIds)) {
        destroyOps.push({ op: 'destroy', id });
      }
      if (destroyOps.length > 0) {
        emitCommitBytes(destroyOps);
      }
      mountedLayerIds.clear();
      mountedViewTypeByLayerId.clear();
      rootLayerIdByRootTag.clear();
      tagToLayerId.clear();
      layerIdToTag.clear();
      mountedShadowNodesByTag.clear();
      layoutMetricsByTag.clear();
      mountedTagsByRoot.clear();
      mountedLayerIdsByRoot.clear();
      lastCommittedNodeByLayerId.clear();
      lastCommittedMutationVersionByLayerId.clear();
      lastCommittedFrameByLayerId.clear();
      lastChildrenByParentLayerId.clear();
      lastParentByLayerId.clear();
      lastContentSigByLayerId.clear();
      jsResponder = null;
      dispatchedCommands.length = 0;
      eventHandler = null;
    },
  };
}
