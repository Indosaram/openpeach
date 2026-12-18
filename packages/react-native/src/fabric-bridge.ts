/**
 * @openpeach/react-native — Phase 3b Fabric UIManager & TurboModule Bridge
 *
 * Wires `createWasmJsiHostImports` (`packages/core/src/native-package-builder.ts`)
 * and `SceneCommitApplier` (`packages/core/src/scene-commit.ts`) so React Native's
 * Fabric globals (`nativeFabricUIManager`, `__turboModuleProxy`, `RN$Bridgeless`)
 * mount Fabric component views directly into the binary commit scene store.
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
import type { SceneNodeInput } from '../../core/src/scene.ts';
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

  RNSScreen: 'RNSScreen',
  RNSScreenStack: 'RNSScreenStack',
  RNSScreenStackHeaderConfig: 'RNSScreenStackHeaderConfig',
};

/** Maps a React Native / Fabric view name or alias to a canonical Fabric component view. */
export function resolveFabricComponentView(viewName: string): FabricComponentViewName {
  return FABRIC_VIEW_ALIAS_MAP[viewName] ?? 'RCTViewComponentView';
}

// ============================================================================
// Fabric ShadowNode, Event Handler & TurboModule Types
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

export type FabricEventHandler = (
  eventTarget: unknown,
  type: string,
  payload?: unknown,
) => void;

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
}

export interface FabricBridgeStats {
  commitCount: number;
  sequence: number;
  layerCount: number;
  mountedTags: number;
  mountedViewTypes: Record<string, number>;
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
  readonly turboModuleProxy: (name: string) => Record<string, unknown> | null;
  registerTurboModule: (name: string, mod: Record<string, unknown>) => void;
  bindWasmInstance: (instance: WebAssembly.Instance) => void;
  loadWasmModule: (
    wasmBytes: Uint8Array | ArrayBuffer,
    options?: { callInit?: boolean; extraImports?: WebAssembly.Imports },
  ) => Promise<LoadedFabricWasmModule>;
  dispatchEvent: (eventTarget: unknown, type: string, payload?: unknown) => boolean;
  toSceneInput: (options?: SceneInputOptions) => SceneNodeInput | null;
  getLastCommitBytes: () => Uint8Array | null;
  getLayerIdForTag: (reactTag: number) => number | undefined;
  commitAnimationOps: (ops: CommitOp[]) => Uint8Array;
  getStats: () => FabricBridgeStats;
  reset: () => void;
}

// ============================================================================
// Prop -> Binary Commit Field Helpers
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
    return rawStyle as Record<string, unknown>;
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
      if (entry && typeof entry === 'object' && typeof (entry as { uri?: unknown }).uri === 'string') {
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

function extractTextValue(props: Record<string, unknown>, componentView: FabricComponentViewName): string | null {
  if (typeof props.text === 'string') return props.text;
  if (componentView === 'RCTTextInputComponentView') {
    if (typeof props.value === 'string') return props.value;
    if (typeof props.defaultValue === 'string') return props.defaultValue;
    if (typeof props.placeholder === 'string') return props.placeholder;
    return '';
  }
  if (componentView === 'RNSScreenStackHeaderConfig' && typeof props.title === 'string') {
    return props.title;
  }
  if (typeof props.children === 'string') return props.children;
  return null;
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

  // Tracked Fabric layers currently mounted in `SceneCommitApplier`
  let sequence = 0;
  let commitCount = 0;
  let lastCommitBytes: Uint8Array | null = null;
  let eventHandler: FabricEventHandler | null = null;

  // Map reactTag -> layerId (uint32 >= 1) and view metadata
  let nextLayerId = 1;
  const tagToLayerId = new Map<number, number>();
  const mountedLayerIds = new Set<number>();
  const mountedViewTypeByLayerId = new Map<number, FabricComponentViewName>();
  const rootLayerIdByRootTag = new Map<number, number>();

  const ensureLayerIdForTag = (tag: number): number => {
    const existing = tagToLayerId.get(tag);
    if (existing !== undefined) return existing;
    const id = nextLayerId++;
    tagToLayerId.set(tag, id);
    return id;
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

  // Build binary CommitOps for a single FabricNodeHandle
  const emitNodeOps = (
    node: FabricNodeHandle,
    parentLayerId: number | null,
    childIndex: number,
    nextMounted: Set<number>,
    ops: CommitOp[],
  ): void => {
    const layerId = ensureLayerIdForTag(node.reactTag);
    nextMounted.add(layerId);
    mountedViewTypeByLayerId.set(layerId, node.componentView);

    const kind = layerKindForView(node.componentView);
    if (!mountedLayerIds.has(layerId)) {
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

    const x = numOr(merged.left ?? merged.x, 0);
    const y = numOr(merged.top ?? merged.y, 0);
    const w = numOr(merged.width, defaultW);
    const h = numOr(merged.height, defaultH);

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
    }

    if (typeof merged.zIndex === 'number' && Number.isFinite(merged.zIndex)) {
      fields.push({
        field: OP_FIELD.Z_POSITION.id,
        value: { type: OP_VT.F64, value: merged.zIndex },
      });
    }

    if (merged.hidden === true || merged.display === 'none') {
      fields.push({ field: OP_FIELD.HIDDEN.id, value: { type: OP_VT.U32, value: 1 } });
    } else if (merged.hidden === false || merged.display === 'flex') {
      fields.push({ field: OP_FIELD.HIDDEN.id, value: { type: OP_VT.U32, value: 0 } });
    }

    const bgColor = parseRgbaColor(merged.backgroundColor);
    if (bgColor) {
      fields.push({
        field: OP_FIELD.BACKGROUND_COLOR.id,
        value: { type: OP_VT.COLOR, value: bgColor },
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
    }

    if (typeof merged.borderWidth === 'number' && Number.isFinite(merged.borderWidth)) {
      fields.push({
        field: OP_FIELD.BORDER_WIDTH.id,
        value: { type: OP_VT.F64, value: merged.borderWidth },
      });
    }

    const borderColor = parseRgbaColor(merged.borderColor);
    if (borderColor) {
      fields.push({
        field: OP_FIELD.BORDER_COLOR.id,
        value: { type: OP_VT.COLOR, value: borderColor },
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
      const textStr = extractTextValue(merged, node.componentView) ?? '';
      const textColor =
        parseRgbaColor(merged.color ?? merged.titleColor) ?? ([0, 0, 0, 1] as Rgba);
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

    for (let i = 0; i < node.children.length; i++) {
      emitNodeOps(node.children[i]!, layerId, i, nextMounted, ops);
    }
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
        props: { ...node.props, ...(newProps ?? {}) },
        children: [...node.children],
      };
    },

    cloneNodeWithNewChildrenAndProps(node, newProps) {
      return {
        ...node,
        props: { ...node.props, ...(newProps ?? {}) },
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
      const nextMounted = new Set<number>();

      // If the single top-level child is already an explicit RCTRootComponentView, use it as root.
      // Otherwise ensure an implicit OP_KIND.ROOT layer for `rootTag`.
      const singleExplicitRoot =
        children.length === 1 && children[0]!.componentView === 'RCTRootComponentView'
          ? children[0]!
          : null;

      if (singleExplicitRoot) {
        emitNodeOps(singleExplicitRoot, null, 0, nextMounted, ops);
        rootLayerIdByRootTag.set(rootTag, ensureLayerIdForTag(singleExplicitRoot.reactTag));
      } else {
        let rootLayerId = rootLayerIdByRootTag.get(rootTag);
        if (rootLayerId === undefined) {
          rootLayerId = ensureLayerIdForTag(rootTag);
          rootLayerIdByRootTag.set(rootTag, rootLayerId);
        }
        nextMounted.add(rootLayerId);
        mountedViewTypeByLayerId.set(rootLayerId, 'RCTRootComponentView');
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

        for (let i = 0; i < children.length; i++) {
          emitNodeOps(children[i]!, rootLayerId, i, nextMounted, ops);
        }
      }

      // Destroy layers removed from the committed tree
      for (const existingLayerId of Array.from(mountedLayerIds)) {
        if (!nextMounted.has(existingLayerId)) {
          ops.push({ op: 'destroy', id: existingLayerId });
          mountedLayerIds.delete(existingLayerId);
          mountedViewTypeByLayerId.delete(existingLayerId);
        }
      }

      sequence += 1;
      const bytes = encodeCommit({ sequence, ops });
      lastCommitBytes = bytes;
      applier.applyBytes(bytes);
      commitCount += 1;
    },

    registerEventHandler(handler) {
      eventHandler = handler;
    },
  };

  // Install Fabric & Bridgeless globals onto the JSI host globalObject
  globalObject.nativeFabricUIManager = nativeFabricUIManager;
  globalObject.__turboModuleProxy = turboModuleProxy;
  globalObject.RN$Bridgeless = true;

  return {
    applier,
    jsiBridge,
    globalObject,
    nativeFabricUIManager,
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
        'instance' in instantiated ? instantiated.instance : (instantiated as unknown as WebAssembly.Instance);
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
            throw new Error(`openpeach_scene_commit produced empty buffer (ptr=${ptr}, len=${len})`);
          }
          const commitCopy = new Uint8Array(exports.memory.buffer, ptr, len).slice();
          lastCommitBytes = commitCopy;
          applier.applyBytes(commitCopy);
          sequence = Math.max(sequence, applier.sequence);
          commitCount += 1;
          return commitCopy;
        },
      };
    },
    dispatchEvent(eventTarget, type, payload) {
      if (!eventHandler) return false;
      eventHandler(eventTarget, type, payload);
      return true;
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
    commitAnimationOps(ops) {
      sequence += 1;
      const bytes = encodeCommit({ sequence, ops });
      lastCommitBytes = bytes;
      applier.applyBytes(bytes);
      commitCount += 1;
      return bytes;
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
        mountedViewTypes,
        handleStats: jsiBridge.getHandleStats(),
      };
    },
    reset() {
      const destroyOps: CommitOp[] = [];
      for (const id of Array.from(mountedLayerIds)) {
        destroyOps.push({ op: 'destroy', id });
      }
      if (destroyOps.length > 0) {
        sequence += 1;
        const bytes = encodeCommit({ sequence, ops: destroyOps });
        lastCommitBytes = bytes;
        applier.applyBytes(bytes);
      }
      mountedLayerIds.clear();
      mountedViewTypeByLayerId.clear();
      rootLayerIdByRootTag.clear();
      tagToLayerId.clear();
      eventHandler = null;
    },
  };
}
