/**
 * @openpeach/react-native — Fabric UIManager, Yoga ShadowTree & TurboModule Bridge
 *
 * Wires `createWasmJsiHostImports` (`packages/core/src/native-package-builder.ts`),
 * Yoga `ShadowTree` layout (`computeLayout` + `SafeAreaView` inset propagation),
 * `FabricEventEmitter` synthetic event dispatch, and `SceneCommitApplier` /
 * `native/compositor/` OPCM emission so upstream `ReactFabric` (or its vendored
 * `react-reconciler` fallback) speaks the exact `nativeFabricUIManager` ABI.
 *
 * Supports `OPENPEACH_PIPELINE=framework` routing without affecting legacy RN paths.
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
  OP_CONTENT,
  OP_CORNER_CURVE,
  OP_FIELD,
  OP_GRAVITY,
  OP_IMAGE_RENDERING,
  OP_KIND,
  OP_LINE_BREAK,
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
import { OPENPEACH_PIPELINE_ENV } from '../../core/src/swiftui-project-scanner.ts';

// ============================================================================
// Pipeline Routing (`OPENPEACH_PIPELINE=framework|legacy`)
// ============================================================================

export type ReactNativePipeline = 'legacy' | 'framework';

export interface ResolveReactNativePipelineOptions {
  /** Optional explicit override (`'framework'` or `'legacy'`). */
  explicitPipeline?: ReactNativePipeline;
  /** Optional environment map (defaults to `process.env`). */
  env?: Record<string, string | undefined>;
  /** Whether a compiled framework/Fabric runtime is available for the project. */
  hasFabricRuntime?: boolean;
}

/**
 * Resolves whether React Native uses the clean-room Fabric framework pipeline
 * or the legacy TS reconciler. Honors `OPENPEACH_PIPELINE=framework|legacy`
 * and never branches on app names.
 */
export function resolveReactNativePipeline(
  options: ResolveReactNativePipelineOptions = {},
): { pipeline: ReactNativePipeline; reason: string } {
  if (options.explicitPipeline === 'framework' || options.explicitPipeline === 'legacy') {
    return {
      pipeline: options.explicitPipeline,
      reason: `explicit:${options.explicitPipeline}`,
    };
  }

  const env = options.env ?? process.env;
  const rawOverride = env[OPENPEACH_PIPELINE_ENV];
  if (typeof rawOverride === 'string') {
    const normalized = rawOverride.trim().toLowerCase();
    if (normalized === 'framework') {
      return { pipeline: 'framework', reason: `env:${OPENPEACH_PIPELINE_ENV}=framework` };
    }
    if (normalized === 'legacy') {
      return { pipeline: 'legacy', reason: `env:${OPENPEACH_PIPELINE_ENV}=legacy` };
    }
  }

  if (options.hasFabricRuntime) {
    return { pipeline: 'framework', reason: 'capability:fabric-runtime' };
  }

  return { pipeline: 'legacy', reason: 'capability:rn-legacy' };
}

// ============================================================================
// Supported Fabric Component Views
// ============================================================================

export const SUPPORTED_FABRIC_COMPONENT_VIEWS = [
  'RCTViewComponentView',
  'RCTParagraphComponentView',
  'RCTScrollViewComponentView',
  'RCTImageComponentView',
  'RCTTextInputComponentView',
  'RCTRootComponentView',
  'RNCSafeAreaView',
  'RNSScreen',
  'RNSScreenStack',
  'RNSScreenStackHeaderConfig',
] as const;

export type FabricComponentViewName = (typeof SUPPORTED_FABRIC_COMPONENT_VIEWS)[number];

const FABRIC_VIEW_ALIAS_MAP: Readonly<Record<string, FabricComponentViewName>> = {
  RCTViewComponentView: 'RCTViewComponentView',
  RCTView: 'RCTViewComponentView',
  View: 'RCTViewComponentView',

  RCTParagraphComponentView: 'RCTParagraphComponentView',
  RCTText: 'RCTParagraphComponentView',
  RCTRawText: 'RCTParagraphComponentView',
  RCTVirtualText: 'RCTParagraphComponentView',
  Paragraph: 'RCTParagraphComponentView',
  Text: 'RCTParagraphComponentView',

  RCTScrollViewComponentView: 'RCTScrollViewComponentView',
  RCTScrollView: 'RCTScrollViewComponentView',
  ScrollView: 'RCTScrollViewComponentView',

  RCTImageComponentView: 'RCTImageComponentView',
  RCTImageView: 'RCTImageComponentView',
  Image: 'RCTImageComponentView',

  RCTTextInputComponentView: 'RCTTextInputComponentView',
  RCTSinglelineTextInputView: 'RCTTextInputComponentView',
  RCTMultilineTextInputView: 'RCTTextInputComponentView',
  TextInput: 'RCTTextInputComponentView',

  RCTRootComponentView: 'RCTRootComponentView',
  RootView: 'RCTRootComponentView',

  RNCSafeAreaView: 'RNCSafeAreaView',
  RNCSafeAreaProvider: 'RNCSafeAreaView',
  SafeAreaView: 'RNCSafeAreaView',
  SafeAreaProvider: 'RNCSafeAreaView',

  RNSScreen: 'RNSScreen',
  RNSScreenStack: 'RNSScreenStack',
  RNSScreenStackHeaderConfig: 'RNSScreenStackHeaderConfig',
};

/** Maps a React Native / Fabric view name or alias to a canonical Fabric component view. */
export function resolveFabricComponentView(viewName: string): FabricComponentViewName {
  return FABRIC_VIEW_ALIAS_MAP[viewName] ?? 'RCTViewComponentView';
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

/**
 * Event emitter bridging native / compositor events back into `ReactFabric`'s
 * registered `nativeFabricUIManager.registerEventHandler` callback.
 */
export interface FabricEventEmitter {
  /** Dispatch a synthetic event directly to a Fabric event target. */
  dispatchEvent: (eventTarget: unknown, type: string, payload?: unknown) => boolean;
  /** Resolve a mounted `reactTag` to its `eventTarget` and dispatch a synthetic event. */
  receiveEvent: (reactTag: number, topLevelType: string, payload?: unknown) => boolean;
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
  toSceneInput: (options?: SceneInputOptions) => SceneNodeInput | null;
  getLastCommitBytes: () => Uint8Array | null;
  getLayerIdForTag: (reactTag: number) => number | undefined;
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
      child.viewName === 'RCTVirtualText' ||
      child.componentView === 'RCTParagraphComponentView'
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
  if (typeof props.text === 'string') return props.text;
  if (componentView === 'RCTTextInputComponentView') {
    if (typeof props.value === 'string' && props.value.length > 0) return props.value;
    if (typeof props.value === 'number' && props.value !== 0) return String(props.value);
    if (typeof props.defaultValue === 'string' && props.defaultValue.length > 0) {
      return props.defaultValue;
    }
    if (typeof props.placeholder === 'string') return props.placeholder;
    return '';
  }
  if (componentView === 'RNSScreenStackHeaderConfig' && typeof props.title === 'string') {
    return props.title;
  }
  if (typeof props.children === 'string') return props.children;
  if (typeof props.children === 'number') return String(props.children);
  if (componentView === 'RCTParagraphComponentView' && node.children.length > 0) {
    return collectNestedText(node);
  }
  return null;
}

function isFoldableRawTextChild(child: FabricNodeHandle): boolean {
  return (
    child.viewName === 'RCTRawText' ||
    child.viewName === 'RCTVirtualText' ||
    child.componentView === 'RCTParagraphComponentView'
  );
}

function layerKindForView(componentView: FabricComponentViewName): number {
  switch (componentView) {
    case 'RCTRootComponentView':
      return OP_KIND.ROOT;
    case 'RCTParagraphComponentView':
    case 'RCTTextInputComponentView':
    case 'RNSScreenStackHeaderConfig':
      return OP_KIND.TEXT;
    case 'RCTImageComponentView':
      return OP_KIND.IMAGE;
    default:
      return OP_KIND.LAYER;
  }
}

function sceneNodeTypeForView(componentView: FabricComponentViewName): string {
  switch (componentView) {
    case 'RCTParagraphComponentView':
    case 'RNSScreenStackHeaderConfig':
      return 'Text';
    case 'RCTTextInputComponentView':
      return 'TextInput';
    case 'RCTImageComponentView':
      return 'Image';
    case 'RCTScrollViewComponentView':
      return 'ScrollView';
    default:
      return 'View';
  }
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

interface ShadowLayoutEntry {
  node: FabricNodeHandle;
  foldedTextChildren: FabricNodeHandle[];
  childEntries: ShadowLayoutEntry[];
}

function buildShadowSceneInput(
  node: FabricNodeHandle,
  viewport: { width: number; height: number },
  remainingSafeArea: SafeAreaEdges,
  isTopLevelRoot: boolean,
): { input: SceneNodeInput; entry: ShadowLayoutEntry } {
  const rawStyle = flattenStyle(node.props.style);
  const style: Record<string, unknown> = { ...rawStyle };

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

  // Root & ScrollView & Header defaults matching React Native Yoga behavior
  if (isTopLevelRoot || node.componentView === 'RCTRootComponentView') {
    if (style.width === undefined) style.width = viewport.width;
    if (style.height === undefined) style.height = viewport.height;
    if (style.flexDirection === undefined) style.flexDirection = 'column';
  } else if (node.componentView === 'RCTScrollViewComponentView') {
    if (style.flex === undefined && style.height === undefined) style.flex = 1;
    if (style.flexDirection === undefined) {
      style.flexDirection = node.props.horizontal ? 'row' : 'column';
    }
    if (style.overflow === undefined) style.overflow = 'hidden';
  } else if (node.componentView === 'RNSScreenStackHeaderConfig') {
    if (style.width === undefined) style.width = viewport.width;
    if (style.height === undefined) style.height = 44;
  }

  // SafeAreaView inset propagation (mirrors iOS RNCSafeAreaView Yoga padding)
  let nextSafeArea: SafeAreaEdges = remainingSafeArea;
  if (node.componentView === 'RNCSafeAreaView') {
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
    const edges = Array.isArray(node.props.edges)
      ? new Set(node.props.edges as string[])
      : null;
    const applyTop = !alreadyOffsetTop && (!edges || edges.has('top'));
    const applyBottom = !alreadyOffsetTop && (!edges || edges.has('bottom'));
    const applyLeft = !edges || edges.has('left');
    const applyRight = !edges || edges.has('right');

    const basePad = numOr(style.padding, 0);
    const basePadV = numOr(style.paddingVertical, basePad);
    const basePadH = numOr(style.paddingHorizontal, basePad);

    if (applyTop && effectiveInsets.top > 0) {
      style.paddingTop = numOr(style.paddingTop, basePadV) + effectiveInsets.top;
    }
    if (applyBottom && effectiveInsets.bottom > 0) {
      style.paddingBottom = numOr(style.paddingBottom, basePadV) + effectiveInsets.bottom;
    }
    if (applyLeft && effectiveInsets.left > 0) {
      style.paddingLeft = numOr(style.paddingLeft, basePadH) + effectiveInsets.left;
    }
    if (applyRight && effectiveInsets.right > 0) {
      style.paddingRight = numOr(style.paddingRight, basePadH) + effectiveInsets.right;
    }

    nextSafeArea = {
      top: applyTop ? 0 : remainingSafeArea.top,
      right: applyRight ? 0 : remainingSafeArea.right,
      bottom: applyBottom ? 0 : remainingSafeArea.bottom,
      left: applyLeft ? 0 : remainingSafeArea.left,
    };
  }

  // Fold RCTRawText / nested text fragments into parent RCTParagraphComponentView
  const foldedTextChildren: FabricNodeHandle[] = [];
  const childInputs: SceneNodeInput[] = [];
  const childEntries: ShadowLayoutEntry[] = [];

  if (node.componentView === 'RCTParagraphComponentView') {
    for (const child of node.children) {
      if (isFoldableRawTextChild(child)) {
        foldedTextChildren.push(child);
      } else {
        const built = buildShadowSceneInput(child, viewport, nextSafeArea, false);
        childInputs.push(built.input);
        childEntries.push(built.entry);
      }
    }
  } else {
    for (const child of node.children) {
      const built = buildShadowSceneInput(child, viewport, nextSafeArea, false);
      childInputs.push(built.input);
      childEntries.push(built.entry);
    }
  }

  const mergedProps: Record<string, unknown> = { ...node.props, ...style };
  const textValue = extractTextValue(node, mergedProps, node.componentView);
  const imageUri =
    node.componentView === 'RCTImageComponentView' ? extractImageSourceUri(mergedProps) : null;

  const input: SceneNodeInput = {
    type: sceneNodeTypeForView(node.componentView),
    testID: typeof node.props.testID === 'string' ? node.props.testID : undefined,
    style: style as SceneNodeInput['style'],
    text: textValue ?? undefined,
    placeholder:
      node.componentView === 'RCTTextInputComponentView' && typeof node.props.placeholder === 'string'
        ? node.props.placeholder
        : undefined,
    imagePath: imageUri ?? undefined,
    children: childInputs.length > 0 ? childInputs : undefined,
  };

  return {
    input,
    entry: { node, foldedTextChildren, childEntries },
  };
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
        getConstants: () => ({
          Dimensions: {
            window: {
              width: viewport.width,
              height: viewport.height,
              scale: viewport.scale,
              fontScale: 1,
            },
            screen: {
              width: viewport.width,
              height: viewport.height,
              scale: viewport.scale,
              fontScale: 1,
            },
          },
        }),
      },
    ],
    [
      'Appearance',
      {
        getColorScheme: () => 'light',
        setColorScheme: () => {},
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

  // Register shadow nodes + Yoga layout metrics and emit binary CommitOps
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

    if (parentLayerId !== null) {
      ops.push({ op: 'insert', parent: parentLayerId, id: layerId, index: childIndex });
    }

    const style = flattenStyle(node.props.style);
    const merged: Record<string, unknown> = { ...node.props, ...style };

    const isRoot = node.componentView === 'RCTRootComponentView';
    const isHeaderConfig = node.componentView === 'RNSScreenStackHeaderConfig';
    const defaultW = isRoot ? viewport.width : isHeaderConfig ? viewport.width : 0;
    const defaultH = isRoot ? viewport.height : isHeaderConfig ? 44 : 0;

    // Prefer Yoga ShadowTree computed layout metrics; fall back to explicit style coords if unavailable
    const pageX = layoutNode ? roundCoord(layoutNode.modelRect.x) : numOr(merged.left ?? merged.x, 0) + parentOriginX;
    const pageY = layoutNode ? roundCoord(layoutNode.modelRect.y) : numOr(merged.top ?? merged.y, 0) + parentOriginY;
    const x = layoutNode ? roundCoord(layoutNode.modelRect.x - parentOriginX) : numOr(merged.left ?? merged.x, 0);
    const y = layoutNode ? roundCoord(layoutNode.modelRect.y - parentOriginY) : numOr(merged.top ?? merged.y, 0);
    const w = layoutNode ? Math.max(0, roundCoord(layoutNode.modelRect.width)) : numOr(merged.width, defaultW);
    const h = layoutNode ? Math.max(0, roundCoord(layoutNode.modelRect.height)) : numOr(merged.height, defaultH);

    const metrics: FabricLayoutMetrics = { x, y, width: w, height: h, pageX, pageY };
    layoutMetricsByTag.set(node.reactTag, metrics);

    // Track folded raw-text child tags so findShadowNodeByTag_DEPRECATED & cleanup stay consistent
    for (const folded of entry.foldedTextChildren) {
      nextCommittedTags.add(folded.reactTag);
      mountedShadowNodesByTag.set(folded.reactTag, folded);
      layoutMetricsByTag.set(folded.reactTag, metrics);
    }

    // ScrollView contentOffset maps to CALayer bounds origin
    let boundsX = 0;
    let boundsY = 0;
    if (node.componentView === 'RCTScrollViewComponentView') {
      const offset = merged.contentOffset as { x?: unknown; y?: unknown } | undefined;
      if (offset && typeof offset === 'object') {
        boundsX = numOr(offset.x, 0);
        boundsY = numOr(offset.y, 0);
      }
    }

    const fields: LayerFieldValue[] = [
      { field: OP_FIELD.BOUNDS.id, value: { type: OP_VT.RECT, value: [boundsX, boundsY, w, h] } },
      {
        field: OP_FIELD.POSITION.id,
        value: { type: OP_VT.VEC2, value: [x + w * 0.5, y + h * 0.5] },
      },
    ];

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

    if (merged.hidden === true || merged.display === 'none') {
      fields.push({ field: OP_FIELD.HIDDEN.id, value: { type: OP_VT.U32, value: 1 } });
    } else if (merged.hidden === false || merged.display === 'flex' || isExistingLayer) {
      fields.push({ field: OP_FIELD.HIDDEN.id, value: { type: OP_VT.U32, value: 0 } });
    }

    const bgColor = parseRgbaColor(merged.backgroundColor);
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
      node.componentView === 'RCTScrollViewComponentView' ||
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

    if (node.componentView === 'RCTImageComponentView') {
      fields.push({
        field: OP_FIELD.CONTENTS_GRAVITY.id,
        value: { type: OP_VT.U32, value: mapResizeModeToGravity(merged.resizeMode) },
      });
    }

    ops.push({ op: 'setLayer', id: layerId, fields });

    // Content payload for text / image / header-config component views
    if (
      node.componentView === 'RCTParagraphComponentView' ||
      node.componentView === 'RCTTextInputComponentView' ||
      (node.componentView === 'RNSScreenStackHeaderConfig' && typeof merged.title === 'string')
    ) {
      const textStr = extractTextValue(node, merged, node.componentView) ?? '';
      const isShowingPlaceholder =
        node.componentView === 'RCTTextInputComponentView' &&
        !merged.value &&
        !merged.defaultValue &&
        typeof merged.placeholder === 'string';
      const textColor =
        parseRgbaColor(
          isShowingPlaceholder
            ? merged.placeholderTextColor ?? merged.color
            : merged.color ?? merged.titleColor,
        ) ?? ([0, 0, 0, 1] as Rgba);
      const fontSize = numOr(merged.fontSize ?? merged.titleFontSize, 17);
      const fontFamily =
        typeof merged.fontFamily === 'string'
          ? merged.fontFamily
          : typeof merged.titleFontFamily === 'string'
            ? merged.titleFontFamily
            : '';
      const fontWeight = mapFontWeightToUiKit(merged.fontWeight ?? merged.titleFontWeight);
      const lineHeight = numOr(merged.lineHeight, 0);
      const numberOfLines = Math.max(0, Math.floor(numOr(merged.numberOfLines, 0)));

      const commitText: CommitText = {
        alignment: mapTextAlign(merged.textAlign),
        lineBreakMode:
          numberOfLines > 0 ? OP_LINE_BREAK.TRUNCATE_TAIL : OP_LINE_BREAK.WORD_WRAP,
        numberOfLines,
        lineSpacing: 0,
        minimumLineHeight: lineHeight,
        maximumLineHeight: lineHeight,
        lineHeightMultiple: 0,
        runs: [
          {
            text: textStr,
            fontFamily,
            fontSize,
            fontWeight,
            fontTraits: 0,
            color: textColor,
            kern: numOr(merged.letterSpacing, 0),
            underlineStyle: 0,
            strikethroughStyle: 0,
            baselineOffset: 0,
          },
        ],
      };

      ops.push({
        op: 'setContent',
        id: layerId,
        content: { kind: OP_CONTENT.TEXT, text: commitText },
      });
    } else if (node.componentView === 'RCTImageComponentView') {
      const uri = extractImageSourceUri(merged);
      if (uri) {
        const imageId = registerImageUri(uri);
        const tint = parseRgbaColor(merged.tintColor);
        ops.push({
          op: 'setContent',
          id: layerId,
          content: {
            kind: OP_CONTENT.IMAGE,
            imageId,
            renderingMode: tint ? OP_IMAGE_RENDERING.TEMPLATE : OP_IMAGE_RENDERING.ORIGINAL,
            tint: tint ?? [0, 0, 0, 0],
          },
        });
      }
    }

    const childLayouts = layoutNode?.children ?? [];
    for (let i = 0; i < entry.childEntries.length; i++) {
      emitShadowEntryOps(
        entry.childEntries[i]!,
        childLayouts[i] ?? null,
        layerId,
        pageX,
        pageY,
        i,
        nextMountedLayers,
        nextCommittedTags,
        ops,
      );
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
      return {
        reactTag,
        viewName,
        componentView: resolveFabricComponentView(viewName),
        rootTag,
        props: props ? { ...props } : {},
        eventTarget: eventTarget ?? null,
        children: [],
      };
    },

    cloneNode(node) {
      return {
        ...node,
        props: { ...node.props },
        children: [...node.children],
      };
    },

    cloneNodeWithNewChildren(node) {
      return {
        ...node,
        props: { ...node.props },
        children: [],
      };
    },

    cloneNodeWithNewProps(node, newProps) {
      return {
        ...node,
        props: mergeClonedProps(node.props, newProps),
        children: [...node.children],
      };
    },

    cloneNodeWithNewChildrenAndProps(node, newProps) {
      return {
        ...node,
        props: mergeClonedProps(node.props, newProps),
        children: [],
      };
    },

    appendChild(parentNode, childNode) {
      parentNode.children.push(childNode);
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
        for (const oldLayerId of Array.from(prevRootLayers)) {
          if (mountedLayerIds.has(oldLayerId)) {
            ops.push({ op: 'destroy', id: oldLayerId });
          }
          const oldTag = layerIdToTag.get(oldLayerId);
          if (oldTag !== undefined) {
            purgeTag(oldTag);
          } else {
            mountedLayerIds.delete(oldLayerId);
            mountedViewTypeByLayerId.delete(oldLayerId);
          }
        }
        for (const oldTag of Array.from(prevRootTags)) {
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

      // If the single top-level child is already an explicit RCTRootComponentView, use it as root.
      // Otherwise ensure an implicit OP_KIND.ROOT layer for `rootTag`.
      const singleExplicitRoot =
        children.length === 1 && children[0]!.componentView === 'RCTRootComponentView'
          ? children[0]!
          : null;

      if (singleExplicitRoot) {
        const built = buildShadowSceneInput(singleExplicitRoot, viewport, initialSafeArea, true);
        const laidOut = computeLayout(built.input, layoutViewport, { borderBox: true });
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
        );
        rootLayerIdByRootTag.set(rootTag, ensureLayerIdForTag(singleExplicitRoot.reactTag));
      } else {
        let rootLayerId = rootLayerIdByRootTag.get(rootTag);
        if (rootLayerId === undefined) {
          rootLayerId = ensureLayerIdForTag(rootTag);
          rootLayerIdByRootTag.set(rootTag, rootLayerId);
        }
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
          buildShadowSceneInput(child, viewport, initialSafeArea, false),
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
        const laidOutRoot = computeLayout(rootInput, layoutViewport, { borderBox: true });

        for (let i = 0; i < builtChildren.length; i++) {
          emitShadowEntryOps(
            builtChildren[i]!.entry,
            laidOutRoot.children[i] ?? null,
            rootLayerId,
            0,
            0,
            i,
            nextRootLayers,
            nextRootTags,
            ops,
          );
        }
      }

      // Destroy layers removed from this root's committed tree & purge orphaned tags
      for (const existingLayerId of Array.from(prevRootLayers)) {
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
          }
        }
      }
      for (const existingTag of Array.from(prevRootTags)) {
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
        shadowNode.componentView === 'RCTScrollViewComponentView' &&
        commandName === 'scrollTo' &&
        record.args.length >= 2
      ) {
        const layerId = tagToLayerId.get(reactTag);
        const metrics = layoutMetricsByTag.get(reactTag);
        if (layerId !== undefined && metrics) {
          const sx = numOr(record.args[0], 0);
          const sy = numOr(record.args[1], 0);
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
    hasHandler() {
      return eventHandler !== null;
    },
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
    toSceneInput(sceneOptions) {
      return applier.toSceneInput(sceneOptions);
    },
    getLastCommitBytes() {
      return lastCommitBytes;
    },
    getLayerIdForTag(reactTag) {
      return tagToLayerId.get(reactTag);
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
      jsResponder = null;
      dispatchedCommands.length = 0;
      eventHandler = null;
    },
  };
}
