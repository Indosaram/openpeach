/**
 * @openpeach/react-native — Upstream ReactFabric Resolution & Persistent-Mode Fabric Renderer
 *
 * Resolves the app's upstream `react-native/Libraries/Renderer/implementations/ReactFabric-prod.js`
 * (or dev equivalent when configured) when present and compatible with the active React runtime,
 * falling back cleanly to a pinned vendored persistent-mode `react-reconciler` host config that
 * speaks the exact `nativeFabricUIManager` ABI (`createNode`, `cloneNode*`, `appendChild`,
 * `createChildSet`, `appendChildToSet`, `completeRoot`, `registerEventHandler`, `dispatchCommand`,
 * `measure`, `measureInWindow`, `measureLayout`, `setJSResponder`, `clearJSResponder`,
 * `findShadowNodeByTag_DEPRECATED`).
 *
 * Zero imports or calls into legacy `packages/react-native/src/reconciler.ts`.
 */

import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { createElement, isValidElement, type ReactNode } from 'react';
import ReactReconciler from 'react-reconciler';
import {
  ConcurrentRoot,
  DefaultEventPriority,
  DiscreteEventPriority,
  NoEventPriority,
} from 'react-reconciler/constants';
import type { SafeAreaInsets } from '../../core/src/device-presets.ts';
import {
  createFabricBridge,
  invalidateFabricNodeHandle,
  type FabricBridge,
  type FabricChildSet,
  type FabricMeasureCallback,
  type FabricMeasureInWindowCallback,
  type FabricMeasureLayoutOnFail,
  type FabricMeasureLayoutOnSuccess,
  type FabricNodeHandle,
  type NativeFabricUIManager,
} from './fabric-bridge.ts';
import { setAnimationFrameBatcher } from './runtime/animated-driver.ts';
import { isReanimatedStyleHandle } from './runtime/reanimated.ts';
import {
  DEFAULT_SAFE_AREA_INSETS,
  Dimensions,
  SafeAreaInsetsContext,
  setWindowDimensions,
  StyleSheet,
  type SceneNode,
  type WindowMetrics,
} from './index.ts';
import { globalVirtualKeyboardController } from '../../core/src/virtual-keyboard.ts';

// ============================================================================
// Upstream ReactFabric Resolution
// ============================================================================

export type ReactFabricRendererMode = 'upstream' | 'vendored-fabric-host';

export interface ResolveUpstreamReactFabricOptions {
  /** Application project root directory to search for `node_modules/react-native`. */
  projectDir?: string;
  /** Additional `node_modules` directories to search. */
  extraNodeModulesDirs?: string[];
  /** When true, prefer `ReactFabric-dev.js` over `ReactFabric-prod.js`. */
  dev?: boolean;
  /** Maximum parent directory levels to walk up from `projectDir` (default: 4). */
  maxParentLevels?: number;
}

const REACT_FABRIC_PROD_REL = path.join(
  'react-native',
  'Libraries',
  'Renderer',
  'implementations',
  'ReactFabric-prod.js',
);
const REACT_FABRIC_DEV_REL = path.join(
  'react-native',
  'Libraries',
  'Renderer',
  'implementations',
  'ReactFabric-dev.js',
);

/**
 * Locates the app's upstream `react-native/Libraries/Renderer/implementations/ReactFabric-prod.js`
 * (or `ReactFabric-dev.js` when `dev: true`) if installed in the project's `node_modules`.
 */
export function resolveUpstreamReactFabricPath(
  options: ResolveUpstreamReactFabricOptions = {},
): string | null {
  const relCandidates = options.dev
    ? [REACT_FABRIC_DEV_REL, REACT_FABRIC_PROD_REL]
    : [REACT_FABRIC_PROD_REL, REACT_FABRIC_DEV_REL];

  const nodeModulesDirs: string[] = [];
  if (options.projectDir) {
    let dir = path.resolve(options.projectDir);
    const maxLevels = options.maxParentLevels ?? 4;
    for (let i = 0; i <= maxLevels; i++) {
      nodeModulesDirs.push(path.join(dir, 'node_modules'));
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }
  if (options.extraNodeModulesDirs) {
    for (const extra of options.extraNodeModulesDirs) {
      nodeModulesDirs.push(path.resolve(extra));
    }
  }

  for (const nmDir of nodeModulesDirs) {
    for (const rel of relCandidates) {
      const candidate = path.join(nmDir, rel);
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    }
  }
  return null;
}

export interface UpstreamReactFabricModule {
  render: (
    element: ReactNode,
    containerTag: number,
    callback?: (() => void) | null,
    concurrentRoot?: boolean,
  ) => unknown;
  unmountComponentAtNode: (containerTag: number) => void;
  stopSurface?: (containerTag: number) => void;
  dispatchCommand?: (handle: unknown, command: string, args: unknown[]) => void;
}

export interface LoadedReactFabricRenderer {
  readonly mode: ReactFabricRendererMode;
  readonly resolvedUpstreamPath: string | null;
  readonly upstreamFallbackReason: string | null;
  readonly upstreamModule: UpstreamReactFabricModule | null;
}

export interface LoadReactFabricOptions extends ResolveUpstreamReactFabricOptions {
  /** Attempt to load upstream `ReactFabric-prod.js` when found on disk (default: true). */
  preferUpstream?: boolean;
}

/**
 * Scopes `bridge`'s Fabric globals (`nativeFabricUIManager`, `__turboModuleProxy`,
 * `FabricEventEmitter`, `RN$Bridgeless`) onto `globalThis` for the duration of `fn`
 * and cleanly restores previous values afterward.
 */
function withFabricBridgeGlobals<R>(bridge: FabricBridge, fn: () => R): R {
  const g = globalThis as Record<string, unknown>;
  const prevManager = g.nativeFabricUIManager;
  const prevTurbo = g.__turboModuleProxy;
  const prevEmitter = g.FabricEventEmitter;
  const prevBridgeless = g.RN$Bridgeless;

  g.nativeFabricUIManager = bridge.nativeFabricUIManager;
  g.__turboModuleProxy = bridge.turboModuleProxy;
  g.FabricEventEmitter = bridge.eventEmitter;
  g.RN$Bridgeless = true;

  try {
    return fn();
  } finally {
    if (prevManager === undefined) {
      delete g.nativeFabricUIManager;
    } else {
      g.nativeFabricUIManager = prevManager;
    }
    if (prevTurbo === undefined) {
      delete g.__turboModuleProxy;
    } else {
      g.__turboModuleProxy = prevTurbo;
    }
    if (prevEmitter === undefined) {
      delete g.FabricEventEmitter;
    } else {
      g.FabricEventEmitter = prevEmitter;
    }
    if (prevBridgeless === undefined) {
      delete g.RN$Bridgeless;
    } else {
      g.RN$Bridgeless = prevBridgeless;
    }
  }
}

/**
 * Resolves and loads upstream `ReactFabric-prod.js` when present and compatible
 * with the active React host runtime, falling back cleanly to the pinned vendored
 * persistent-mode `react-reconciler` Fabric host config speaking `nativeFabricUIManager`.
 */
export function loadReactFabricRenderer(
  bridge: FabricBridge,
  options: LoadReactFabricOptions = {},
): LoadedReactFabricRenderer {
  const resolvedUpstreamPath = resolveUpstreamReactFabricPath(options);
  if (!resolvedUpstreamPath || options.preferUpstream === false) {
    return {
      mode: 'vendored-fabric-host',
      resolvedUpstreamPath,
      upstreamFallbackReason: resolvedUpstreamPath ? 'preferUpstream=false' : 'not-found',
      upstreamModule: null,
    };
  }

  try {
    const loaded = withFabricBridgeGlobals(bridge, () => {
      const req = createRequire(resolvedUpstreamPath);
      return req(resolvedUpstreamPath) as Partial<UpstreamReactFabricModule> | null;
    });
    if (
      loaded &&
      typeof loaded.render === 'function' &&
      (typeof loaded.unmountComponentAtNode === 'function' ||
        typeof loaded.stopSurface === 'function')
    ) {
      return {
        mode: 'upstream',
        resolvedUpstreamPath,
        upstreamFallbackReason: null,
        upstreamModule: loaded as UpstreamReactFabricModule,
      };
    }
    return {
      mode: 'vendored-fabric-host',
      resolvedUpstreamPath,
      upstreamFallbackReason: 'upstream-exports-incomplete',
      upstreamModule: null,
    };
  } catch (err) {
    return {
      mode: 'vendored-fabric-host',
      resolvedUpstreamPath,
      upstreamFallbackReason: err instanceof Error ? err.message : String(err),
      upstreamModule: null,
    };
  }
}

// ============================================================================
// Persistent-Mode ReactFabric Host Config (`nativeFabricUIManager` ABI)
// ============================================================================

export interface FabricErrorRecord {
  kind: 'uncaught' | 'caught' | 'recoverable';
  error: unknown;
  componentStack?: string | null;
}

interface FabricEventTargetRecord {
  readonly reactTag: number;
  viewName: string;
  props: Record<string, unknown>;
  container: FabricContainer;
}

interface FabricHostInstance {
  readonly reactTag: number;
  readonly viewName: string;
  readonly node: FabricNodeHandle;
  readonly eventTarget: FabricEventTargetRecord;
  readonly publicInstance: ReactFabricHostComponent;
}

interface FabricTextInstance {
  readonly reactTag: number;
  readonly node: FabricNodeHandle;
  readonly eventTarget: FabricEventTargetRecord;
}

type FabricChild = FabricHostInstance | FabricTextInstance;

interface FabricContainer {
  readonly rootTag: number;
  readonly bridge: FabricBridge;
  readonly ui: NativeFabricUIManager;
  unmounted: boolean;
  commitVersion: number;
  errors: FabricErrorRecord[];
  safeArea: SafeAreaInsets;
  lastCommittedNodes?: FabricNodeHandle[];
  onCommit?: (scene: SceneNode | null, container: FabricContainer) => void;
  commitListeners: Set<(scene: SceneNode | null) => void>;
}

function extractImageSourceFromProps(props: Record<string, unknown>): {
  imageBase64?: string;
  imagePath?: string;
  contentMode?: string;
} {
  let imageBase64 = typeof props.imageBase64 === 'string' ? props.imageBase64 : undefined;
  let imagePath = typeof props.imagePath === 'string' ? props.imagePath : undefined;
  const source = props.source;
  let uri: string | undefined;
  if (typeof source === 'string') {
    uri = source;
  } else if (source && typeof source === 'object' && typeof (source as { uri?: unknown }).uri === 'string') {
    uri = (source as { uri: string }).uri;
  }
  if (uri && !imageBase64 && !imagePath) {
    const dataMatch = uri.match(/^data:[^;]+;base64,(.+)$/i);
    if (dataMatch) {
      imageBase64 = dataMatch[1];
    } else {
      imagePath = uri;
    }
  }
  const contentMode =
    (typeof props.contentMode === 'string' && props.contentMode) ||
    (typeof props.contentFit === 'string' && props.contentFit) ||
    (typeof props.resizeMode === 'string' && props.resizeMode) ||
    'cover';
  return { imageBase64, imagePath, contentMode };
}

function enrichSceneNodeWithFabricNode(
  sceneNode: SceneNode,
  fabricNode: FabricNodeHandle,
): void {
  const props: Record<string, unknown> = fabricNode.props ?? {};
  const rawProps: Record<string, unknown> =
    ((fabricNode.eventTarget &&
      typeof fabricNode.eventTarget === 'object' &&
      (fabricNode.eventTarget as Partial<FabricEventTargetRecord>).props) as
      | Record<string, unknown>
      | undefined) || props;
  if (typeof props.testID === 'string' && !sceneNode.testID) {
    sceneNode.testID = props.testID;
  } else if (typeof rawProps.testID === 'string' && !sceneNode.testID) {
    sceneNode.testID = rawProps.testID;
  }
  if (typeof rawProps.accessibilityLabel === 'string' && !sceneNode.accessibilityLabel) {
    sceneNode.accessibilityLabel = rawProps.accessibilityLabel;
  }
  if (typeof rawProps.accessibilityRole === 'string' && !sceneNode.accessibilityRole) {
    sceneNode.accessibilityRole = rawProps.accessibilityRole;
  }
  if (typeof rawProps.onPress === 'function') {
    sceneNode.onPress = rawProps.onPress as () => void;
  } else if (sceneNode.onPress) {
    delete sceneNode.onPress;
  }
  if (typeof rawProps.onChangeText === 'function') {
    sceneNode.onChangeText = rawProps.onChangeText as (text: string) => void;
  } else if (sceneNode.onChangeText) {
    delete sceneNode.onChangeText;
  }
  if (
    fabricNode.viewName === 'RCTSinglelineTextInputView' ||
    fabricNode.viewName === 'RCTMultilineTextInputView' ||
    fabricNode.viewName === 'TextInput'
  ) {
    sceneNode.type = 'TextInput';
    if (typeof rawProps.placeholder === 'string' && sceneNode.placeholder === undefined) {
      sceneNode.placeholder = rawProps.placeholder;
    }
    if (rawProps.value !== undefined && rawProps.value !== null) {
      const valueStr = String(rawProps.value);
      if (valueStr !== '' || sceneNode.text === undefined) {
        sceneNode.text = valueStr;
      }
    }
    if (typeof rawProps.editable === 'boolean') {
      (sceneNode as { editable?: boolean }).editable = rawProps.editable;
    }
    if (typeof props.focused === 'boolean') {
      (sceneNode as { focused?: boolean }).focused = props.focused;
    }
    if (typeof rawProps.selectionStart === 'number') {
      (sceneNode as { selectionStart?: number }).selectionStart = rawProps.selectionStart;
    }
    if (typeof rawProps.selectionEnd === 'number') {
      (sceneNode as { selectionEnd?: number }).selectionEnd = rawProps.selectionEnd;
    }
    if (typeof rawProps.secureTextEntry === 'boolean') {
      (sceneNode as { secureTextEntry?: boolean }).secureTextEntry = rawProps.secureTextEntry;
    }
    if (typeof rawProps.multiline === 'boolean') {
      (sceneNode as { multiline?: boolean }).multiline = rawProps.multiline;
    }
    // On iOS RCTSinglelineTextInputView, non-string `value` (e.g. numeric 0) or empty value
    // renders `placeholder` in `placeholderTextColor` while preserving `sceneNode.text`.
    if (sceneNode.style) {
      const s = sceneNode.style as Record<string, unknown>;
      const hasNonStringValue =
        rawProps.value !== undefined &&
        rawProps.value !== null &&
        typeof rawProps.value !== 'string';
      const isEmptyValue =
        (rawProps.value === undefined || rawProps.value === null || rawProps.value === '') &&
        (rawProps.defaultValue === undefined ||
          rawProps.defaultValue === null ||
          rawProps.defaultValue === '');
      if (
        typeof sceneNode.placeholder === 'string' &&
        sceneNode.placeholder.length > 0 &&
        (hasNonStringValue || isEmptyValue)
      ) {
        s.__preferPlaceholder = true;
        if (typeof rawProps.placeholderTextColor === 'string') {
          s.__placeholderColor = rawProps.placeholderTextColor;
        }
      } else {
        delete s.__preferPlaceholder;
      }
    }
  }
  if (typeof rawProps.onValueChange === 'function') {
    (sceneNode as { onValueChange?: unknown }).onValueChange = rawProps.onValueChange;
  } else if ((sceneNode as { onValueChange?: unknown }).onValueChange) {
    delete (sceneNode as { onValueChange?: unknown }).onValueChange;
  }
  if (typeof rawProps.disabled === 'boolean') {
    sceneNode.disabled = rawProps.disabled;
  } else if (sceneNode.disabled !== undefined) {
    delete sceneNode.disabled;
  }
  if (rawProps.gesture) {
    (sceneNode as { gesture?: unknown }).gesture = rawProps.gesture;
  } else if ((sceneNode as { gesture?: unknown }).gesture) {
    delete (sceneNode as { gesture?: unknown }).gesture;
  }
  if (props.vectorDrawList && typeof props.vectorDrawList === 'object') {
    (sceneNode as { vectorDrawList?: unknown }).vectorDrawList = props.vectorDrawList;
    sceneNode.props = {
      ...(sceneNode.props ?? {}),
      vectorDrawList: props.vectorDrawList as NonNullable<SceneNode['props']>['vectorDrawList'],
    };
  }
  if (rawProps.keyboardAvoiding && typeof rawProps.keyboardAvoiding === 'object') {
    sceneNode.props = {
      ...(sceneNode.props ?? {}),
      keyboardAvoiding: rawProps.keyboardAvoiding as NonNullable<SceneNode['props']>['keyboardAvoiding'],
    };
  }
  if (rawProps.mapRegion && typeof rawProps.mapRegion === 'object') {
    (sceneNode as { mapRegion?: unknown }).mapRegion = rawProps.mapRegion;
  }
  if (rawProps.webViewSource && typeof rawProps.webViewSource === 'object') {
    (sceneNode as { webViewSource?: unknown }).webViewSource = rawProps.webViewSource;
  }
  if (rawProps.webViewState && typeof rawProps.webViewState === 'object') {
    (sceneNode as { webViewState?: unknown }).webViewState = rawProps.webViewState;
  }
  if (rawProps.maskedView === true) {
    (sceneNode as { maskedView?: boolean }).maskedView = true;
  }
  if (rawProps.linearGradient && typeof rawProps.linearGradient === 'object' && sceneNode.style) {
    (sceneNode.style as Record<string, unknown>).linearGradient = rawProps.linearGradient;
  }
  const isImageView =
    fabricNode.viewName === 'RCTImageView' ||
    fabricNode.viewName === 'ExpoImage' ||
    fabricNode.viewName === 'Image';
  const rawImageBytes =
    props.imageBytes instanceof Uint8Array
      ? props.imageBytes
      : rawProps.imageBytes instanceof Uint8Array
        ? rawProps.imageBytes
        : undefined;
  if (isImageView || props.imageBase64 || props.imagePath || props.source || rawImageBytes) {
    const img = extractImageSourceFromProps(props);
    if (isImageView || img.imageBase64 || img.imagePath || rawImageBytes) {
      sceneNode.type = 'Image';
      if (img.imageBase64) sceneNode.imageBase64 = img.imageBase64;
      if (img.imagePath) sceneNode.imagePath = img.imagePath;
      if (rawImageBytes) {
        (sceneNode as { imageBytes?: Uint8Array }).imageBytes = rawImageBytes;
      }
      if (img.contentMode) {
        (sceneNode as { contentMode?: string }).contentMode = img.contentMode;
      }
    }
  }
  const flatStyle =
    props.style && typeof props.style === 'object' && !Array.isArray(props.style)
      ? (props.style as Record<string, unknown>)
      : undefined;
  if (flatStyle && sceneNode.style) {
    const s = sceneNode.style as Record<string, unknown>;
    for (const key of [
      'flexDirection',
      'borderWidth',
      'borderColor',
      'borderTopWidth',
      'borderBottomWidth',
      'borderLeftWidth',
      'borderRightWidth',
      'borderTopColor',
      'borderBottomColor',
      'overflow',
      'fontFamily',
      'fontWeight',
      'fontStyle',
      'lineHeight',
      'letterSpacing',
      'textDecorationLine',
      ...(sceneNode.type === 'Text' || sceneNode.type === 'TextInput'
        ? [
            'padding',
            'paddingTop',
            'paddingBottom',
            'paddingLeft',
            'paddingRight',
            'paddingHorizontal',
            'paddingVertical',
          ]
        : []),
    ]) {
      if (flatStyle[key] !== undefined && s[key] === undefined) {
        s[key] = flatStyle[key];
      }
    }
    // Resolve CALayer shadow semantics: shadowOpacity defaults to 0, so a lone shadowColor
    // or shadowOpacity <= 0 casts no shadow.
    const rawShadowOpacity =
      typeof flatStyle.shadowOpacity === 'number' ? flatStyle.shadowOpacity : 0;
    if (typeof flatStyle.shadowColor === 'string' && rawShadowOpacity > 0) {
      const clampedOpacity = Math.min(1, rawShadowOpacity);
      const offset = flatStyle.shadowOffset as { width?: number; height?: number } | undefined;
      s.shadowColor =
        clampedOpacity < 1
          ? flatStyle.shadowColor.startsWith('rgba(')
            ? flatStyle.shadowColor
            : flatStyle.shadowColor === '#000' || flatStyle.shadowColor === '#000000'
              ? `rgba(0, 0, 0, ${clampedOpacity})`
              : flatStyle.shadowColor
          : flatStyle.shadowColor;
      s.shadowOffsetX = offset?.width ?? 0;
      s.shadowOffsetY = offset?.height ?? -3;
      s.shadowRadius = typeof flatStyle.shadowRadius === 'number' ? flatStyle.shadowRadius : 3;
    }
  }
  if (rawProps.style && sceneNode.style) {
    const s = sceneNode.style as Record<string, unknown>;
    const collectStyleItems = (val: unknown, out: unknown[]): void => {
      if (!val) return;
      if (Array.isArray(val)) {
        for (const v of val) collectStyleItems(v, out);
      } else {
        out.push(val);
      }
    };
    const styleItems: unknown[] = [];
    collectStyleItems(rawProps.style, styleItems);
    for (const item of styleItems) {
      if (isReanimatedStyleHandle(item)) {
        const evaluated = item.evaluate() as Record<string, unknown>;
        if (typeof evaluated.opacity === 'number') s.opacity = evaluated.opacity;
        if (typeof evaluated.translateX === 'number') s.translateX = evaluated.translateX;
        if (typeof evaluated.translateY === 'number') s.translateY = evaluated.translateY;
        if (typeof evaluated.scale === 'number') {
          s.scale = evaluated.scale;
          s.scaleX = evaluated.scale;
          s.scaleY = evaluated.scale;
        }
        if (typeof evaluated.rotate === 'number') s.rotate = evaluated.rotate;
        if (Array.isArray(evaluated.transform)) {
          for (const t of evaluated.transform as Array<Record<string, unknown>>) {
            if (!t || typeof t !== 'object') continue;
            if (typeof t.translateX === 'number') s.translateX = t.translateX;
            if (typeof t.translateY === 'number') s.translateY = t.translateY;
            if (typeof t.scale === 'number') {
              s.scale = t.scale;
              s.scaleX = t.scale;
              s.scaleY = t.scale;
            }
            if (typeof t.scaleX === 'number') s.scaleX = t.scaleX;
            if (typeof t.scaleY === 'number') s.scaleY = t.scaleY;
            if (typeof t.rotate === 'string') {
              const m = t.rotate.match(/^(-?[\d.]+)(deg|rad)?$/i);
              if (m) {
                const v = Number(m[1]);
                s.rotate = m[2]?.toLowerCase() === 'rad' ? v : (v * Math.PI) / 180;
              }
            } else if (typeof t.rotate === 'number') {
              s.rotate = t.rotate;
            }
          }
        }
      }
    }
  }

  const sceneChildren = sceneNode.children ?? [];
  const fabricChildren = fabricNode.children.filter(
    (c) => c.viewName !== 'RCTRawText' && c.viewName !== 'RawText',
  );
  const count = Math.min(sceneChildren.length, fabricChildren.length);
  for (let i = 0; i < count; i++) {
    enrichSceneNodeWithFabricNode(sceneChildren[i]!, fabricChildren[i]!);
  }
  if (!sceneNode.accessibilityLabel) {
    if (sceneNode.type === 'Text' && typeof sceneNode.text === 'string' && sceneNode.text.length > 0) {
      sceneNode.accessibilityLabel = sceneNode.text;
    } else if (typeof sceneNode.onPress === 'function' || rawProps.accessible === true) {
      const labels: string[] = [];
      const collect = (n: SceneNode) => {
        for (const c of n.children ?? []) {
          if (c.type === 'Text') {
            if (c.accessibilityLabel) labels.push(c.accessibilityLabel);
          } else {
            collect(c);
          }
        }
      };
      collect(sceneNode);
      if (labels.length > 0) {
        sceneNode.accessibilityLabel = labels.join(' ');
      }
    }
  }
}

function getEnrichedFabricScene(container: FabricContainer): SceneNode | null {
  if ((container as { needsNativePropsCommit?: boolean }).needsNativePropsCommit && container.lastCommittedNodes) {
    (container as { needsNativePropsCommit?: boolean }).needsNativePropsCommit = false;
    container.ui.completeRoot(container.rootTag, container.lastCommittedNodes);
  }
  const rootId = container.bridge.getRootLayerIdForRootTag(container.rootTag);
  if (rootId === undefined) return null;
  const scene = (container.bridge.toSceneInput({ rootId }) as unknown as SceneNode) ?? null;
  if (!scene || !container.lastCommittedNodes) return scene;
  const sceneChildren = scene.children ?? [];
  const fabricChildren = container.lastCommittedNodes.filter(
    (c) => c.viewName !== 'RCTRawText' && c.viewName !== 'RawText',
  );
  const count = Math.min(sceneChildren.length, fabricChildren.length);
  for (let i = 0; i < count; i++) {
    enrichSceneNodeWithFabricNode(sceneChildren[i]!, fabricChildren[i]!);
  }
  Object.defineProperty(scene, '__relayoutWithActiveMeasurer', {
    configurable: true,
    enumerable: false,
    value: () => {
      if (!container.lastCommittedNodes) return scene;
      container.ui.completeRoot(container.rootTag, container.lastCommittedNodes);
      return getEnrichedFabricScene(container);
    },
  });
  return scene;
}

/**
 * Host ref handle matching upstream `ReactFabricHostComponent` (`_nativeTag`,
 * `measure`, `measureInWindow`, `measureLayout`, `focus`, `blur`, `setNativeProps`).
 */
export class ReactFabricHostComponent {
  readonly _nativeTag: number;
  private readonly ui: NativeFabricUIManager;
  private nodeHandle: FabricNodeHandle;

  constructor(tag: number, ui: NativeFabricUIManager, node: FabricNodeHandle) {
    this._nativeTag = tag;
    this.ui = ui;
    this.nodeHandle = node;
  }

  /** @internal */
  _updateNode(node: FabricNodeHandle): void {
    this.nodeHandle = node;
  }

  /** @internal */
  get _shadowNode(): FabricNodeHandle {
    return this.nodeHandle;
  }

  measure(callback: FabricMeasureCallback): void {
    this.ui.measure(this.nodeHandle, callback);
  }

  measureInWindow(callback: FabricMeasureInWindowCallback): void {
    this.ui.measureInWindow(this.nodeHandle, callback);
  }

  measureLayout(
    relativeToNativeNode: ReactFabricHostComponent | FabricNodeHandle | number,
    onSuccess: FabricMeasureLayoutOnSuccess,
    onFail?: FabricMeasureLayoutOnFail,
  ): void {
    const rel =
      relativeToNativeNode instanceof ReactFabricHostComponent
        ? relativeToNativeNode._shadowNode
        : relativeToNativeNode;
    this.ui.measureLayout(this.nodeHandle, rel, onFail, onSuccess);
  }

  focus(): void {
    const evTarget = this.nodeHandle.eventTarget as Partial<FabricEventTargetRecord> | undefined;
    const rawProps = evTarget?.props ?? this.nodeHandle.props;
    if (rawProps?.editable === false) return;
    this.ui.dispatchCommand(this.nodeHandle, 'focus', []);
    (this.nodeHandle.props as Record<string, unknown>).focused = true;
    const win = Dimensions.get('window');
    globalVirtualKeyboardController.notifyShow(win.width, win.height, () => {
      this.blur();
    });
    const onFocus = rawProps?.onFocus;
    if (typeof onFocus === 'function') {
      const textVal =
        typeof rawProps?.value === 'string'
          ? rawProps.value
          : typeof rawProps?.defaultValue === 'string'
            ? rawProps.defaultValue
            : '';
      flushFabricSync(() => {
        (onFocus as (e: unknown) => void)({
          nativeEvent: { target: this._nativeTag, text: textVal },
        });
      });
    }
  }

  blur(): void {
    const evTarget = this.nodeHandle.eventTarget as Partial<FabricEventTargetRecord> | undefined;
    const rawProps = evTarget?.props ?? this.nodeHandle.props;
    this.ui.dispatchCommand(this.nodeHandle, 'blur', []);
    (this.nodeHandle.props as Record<string, unknown>).focused = false;
    const win = Dimensions.get('window');
    globalVirtualKeyboardController.notifyHide(win.width, win.height);
    const onBlur = rawProps?.onBlur;
    if (typeof onBlur === 'function') {
      const textVal =
        typeof rawProps?.value === 'string'
          ? rawProps.value
          : typeof rawProps?.defaultValue === 'string'
            ? rawProps.defaultValue
            : '';
      flushFabricSync(() => {
        (onBlur as (e: unknown) => void)({
          nativeEvent: { target: this._nativeTag, text: textVal },
        });
      });
    }
  }

  setNativeProps(nativeProps: Record<string, unknown>): void {
    if (!nativeProps || typeof nativeProps !== 'object') return;
    const normalized = normalizeHostProps(this.nodeHandle.viewName, nativeProps);
    const targetProps = this.nodeHandle.props as Record<string, unknown>;
    for (const [k, v] of Object.entries(normalized)) {
      if (k === 'style' && v && typeof v === 'object') {
        const prevRaw = targetProps.style;
        const prevStyle = Array.isArray(prevRaw)
          ? ((StyleSheet.flatten(prevRaw as Parameters<typeof StyleSheet.flatten>[0]) as
              | Record<string, unknown>
              | undefined) ?? {})
          : prevRaw && typeof prevRaw === 'object'
            ? (prevRaw as Record<string, unknown>)
            : {};
        targetProps.style = { ...prevStyle, ...(v as Record<string, unknown>) };
      } else {
        targetProps[k] = v;
      }
    }
    invalidateFabricNodeHandle(this.nodeHandle);
    const evTarget = this.nodeHandle.eventTarget as Partial<FabricEventTargetRecord> | undefined;
    if (evTarget?.container) {
      (evTarget.container as { needsNativePropsCommit?: boolean }).needsNativePropsCommit = true;
    }
  }
}

// Map top-level Fabric event names to React Native prop callback names
const FABRIC_EVENT_TO_PROP: Readonly<Record<string, string>> = {
  topPress: 'onPress',
  onPress: 'onPress',
  topLongPress: 'onLongPress',
  onLongPress: 'onLongPress',
  topPressIn: 'onPressIn',
  onPressIn: 'onPressIn',
  topPressOut: 'onPressOut',
  onPressOut: 'onPressOut',
  topChangeText: 'onChangeText',
  onChangeText: 'onChangeText',
  topChange: 'onChange',
  onChange: 'onChange',
  topSubmitEditing: 'onSubmitEditing',
  onSubmitEditing: 'onSubmitEditing',
  topFocus: 'onFocus',
  onFocus: 'onFocus',
  topBlur: 'onBlur',
  onBlur: 'onBlur',
  topScroll: 'onScroll',
  onScroll: 'onScroll',
  topLayout: 'onLayout',
  onLayout: 'onLayout',
  topTouchStart: 'onTouchStart',
  onTouchStart: 'onTouchStart',
  topTouchMove: 'onTouchMove',
  onTouchMove: 'onTouchMove',
  topTouchEnd: 'onTouchEnd',
  onTouchEnd: 'onTouchEnd',
  topTouchCancel: 'onTouchCancel',
  onTouchCancel: 'onTouchCancel',
  topValueChange: 'onValueChange',
  onValueChange: 'onValueChange',
};

function normalizeHostViewName(type: string, props?: Record<string, unknown>): string {
  switch (type) {
    case 'View':
    case 'TouchableOpacity':
    case 'TouchableHighlight':
    case 'Pressable':
      return 'RCTView';
    case 'Text':
      return 'RCTText';
    case 'ScrollView':
      return 'RCTScrollView';
    case 'Image':
      return 'RCTImageView';
    case 'TextInput':
      return props?.multiline === true
        ? 'RCTMultilineTextInputView'
        : 'RCTSinglelineTextInputView';
    case 'SafeAreaView':
      return 'RNCSafeAreaView';
    default:
      return type;
  }
}

const TAILWIND_COLORS: Readonly<Record<string, string>> = {
  white: '#FFFFFF',
  black: '#000000',
  transparent: 'transparent',
  'gray-50': '#F9FAFB', 'gray-100': '#F3F4F6', 'gray-200': '#E5E7EB', 'gray-300': '#D1D5DB',
  'gray-400': '#9CA3AF', 'gray-500': '#6B7280', 'gray-600': '#4B5563', 'gray-700': '#374151',
  'gray-800': '#1F2937', 'gray-900': '#111827',
  'neutral-50': '#FAFAFA', 'neutral-100': '#F5F5F5', 'neutral-200': '#E5E5E5', 'neutral-300': '#D4D4D4',
  'neutral-400': '#A3A3A3', 'neutral-500': '#737373', 'neutral-600': '#525252', 'neutral-700': '#404040',
  'neutral-800': '#262626', 'neutral-900': '#171717',
  'slate-100': '#F1F5F9', 'slate-200': '#E2E8F0', 'slate-500': '#64748B', 'slate-600': '#475569',
  'slate-700': '#334155', 'slate-800': '#1E293B', 'slate-900': '#0F172A',
  'red-500': '#EF4444', 'red-600': '#DC2626', 'blue-500': '#3B82F6', 'blue-600': '#2563EB',
  'green-500': '#22C55E', 'green-600': '#16A34A', 'orange-500': '#F97316', 'purple-600': '#9333EA',
  'primary-500': '#000000', 'primary-600': '#000000', 'charcoal-900': '#121212', 'charcoal-950': '#0D0D0D',
};

const TAILWIND_FONT_SIZES: Readonly<Record<string, { fontSize: number; lineHeight: number }>> = {
  xs: { fontSize: 12, lineHeight: 16 },
  sm: { fontSize: 14, lineHeight: 20 },
  base: { fontSize: 16, lineHeight: 24 },
  lg: { fontSize: 18, lineHeight: 28 },
  xl: { fontSize: 20, lineHeight: 28 },
  '2xl': { fontSize: 24, lineHeight: 32 },
  '3xl': { fontSize: 30, lineHeight: 36 },
  '4xl': { fontSize: 36, lineHeight: 40 },
  '5xl': { fontSize: 48, lineHeight: 52 },
  '6xl': { fontSize: 60, lineHeight: 64 },
};

function parseTailwindSpacing(token: string): number | string | undefined {
  if (token === 'full') return '100%';
  if (token === 'auto') return 'auto';
  if (token === 'px') return 1;
  if (token === '0.5') return 2;
  if (token === '1.5') return 6;
  if (token === '2.5') return 10;
  if (token === '3.5') return 14;
  const arb = /^\[(-?\d+(?:\.\d+)?)(px|%)?\]$/.exec(token);
  if (arb) return arb[2] === '%' ? `${arb[1]}%` : Number(arb[1]);
  const n = Number(token);
  if (Number.isFinite(n)) return n * 4;
  return undefined;
}

function resolveTailwindClassName(className: string): Record<string, unknown> {
  const s: Record<string, unknown> = {};
  for (const rawTok of className.trim().split(/\s+/)) {
    if (!rawTok) continue;
    // Skip dark:/hover:/active:/focus:/sm:/md:/lg:/android:/web: variant prefixes (keep ios:)
    if (rawTok.includes(':')) {
      if (rawTok.startsWith('ios:')) {
        Object.assign(s, resolveTailwindClassName(rawTok.slice(4)));
      }
      continue;
    }
    const tok = rawTok;
    if (tok === 'flex') { s.display = 'flex'; continue; }
    if (tok === 'hidden') { s.display = 'none'; continue; }
    if (tok === 'flex-1') { s.flex = 1; continue; }
    if (tok === 'flex-row') { s.flexDirection = 'row'; continue; }
    if (tok === 'flex-col') { s.flexDirection = 'column'; continue; }
    if (tok === 'flex-wrap') { s.flexWrap = 'wrap'; continue; }
    if (tok === 'grow') { s.flexGrow = 1; continue; }
    if (tok === 'shrink-0') { s.flexShrink = 0; continue; }
    if (tok === 'items-start') { s.alignItems = 'flex-start'; continue; }
    if (tok === 'items-center') { s.alignItems = 'center'; continue; }
    if (tok === 'items-end') { s.alignItems = 'flex-end'; continue; }
    if (tok === 'items-stretch') { s.alignItems = 'stretch'; continue; }
    if (tok === 'self-center') { s.alignSelf = 'center'; continue; }
    if (tok === 'self-start') { s.alignSelf = 'flex-start'; continue; }
    if (tok === 'self-end') { s.alignSelf = 'flex-end'; continue; }
    if (tok === 'justify-start') { s.justifyContent = 'flex-start'; continue; }
    if (tok === 'justify-center') { s.justifyContent = 'center'; continue; }
    if (tok === 'justify-end') { s.justifyContent = 'flex-end'; continue; }
    if (tok === 'justify-between') { s.justifyContent = 'space-between'; continue; }
    if (tok === 'justify-around') { s.justifyContent = 'space-around'; continue; }
    if (tok === 'absolute') { s.position = 'absolute'; continue; }
    if (tok === 'relative') { s.position = 'relative'; continue; }
    if (tok === 'inset-0') { s.position = 'absolute'; s.top = 0; s.right = 0; s.bottom = 0; s.left = 0; continue; }
    if (tok === 'overflow-hidden') { s.overflow = 'hidden'; continue; }
    if (tok === 'text-center') { s.textAlign = 'center'; continue; }
    if (tok === 'text-left') { s.textAlign = 'left'; continue; }
    if (tok === 'text-right') { s.textAlign = 'right'; continue; }
    if (tok === 'font-thin') { s.fontWeight = '100'; continue; }
    if (tok === 'font-light') { s.fontWeight = '300'; continue; }
    if (tok === 'font-normal') { s.fontWeight = '400'; continue; }
    if (tok === 'font-medium') { s.fontWeight = '500'; continue; }
    if (tok === 'font-semibold') { s.fontWeight = '600'; continue; }
    if (tok === 'font-bold') { s.fontWeight = '700'; continue; }
    if (tok === 'font-extrabold') { s.fontWeight = '800'; continue; }
    if (tok === 'rounded') { s.borderRadius = 4; continue; }
    if (tok === 'rounded-sm') { s.borderRadius = 2; continue; }
    if (tok === 'rounded-md') { s.borderRadius = 6; continue; }
    if (tok === 'rounded-lg') { s.borderRadius = 8; continue; }
    if (tok === 'rounded-xl') { s.borderRadius = 12; continue; }
    if (tok === 'rounded-2xl') { s.borderRadius = 16; continue; }
    if (tok === 'rounded-3xl') { s.borderRadius = 24; continue; }
    if (tok === 'rounded-full') { s.borderRadius = 9999; continue; }
    if (tok === 'border') { s.borderWidth = 1; continue; }
    const mSp = /^(p|px|py|pt|pb|pl|pr|m|mx|my|mt|mb|ml|mr|w|h|min-w|min-h|max-w|max-h|gap|gap-x|gap-y|top|bottom|left|right)-(.+)$/.exec(tok);
    if (mSp) {
      const val = parseTailwindSpacing(mSp[2]!);
      if (val !== undefined) {
        const propMap: Record<string, string> = {
          p: 'padding', px: 'paddingHorizontal', py: 'paddingVertical',
          pt: 'paddingTop', pb: 'paddingBottom', pl: 'paddingLeft', pr: 'paddingRight',
          m: 'margin', mx: 'marginHorizontal', my: 'marginVertical',
          mt: 'marginTop', mb: 'marginBottom', ml: 'marginLeft', mr: 'marginRight',
          w: 'width', h: 'height', 'min-w': 'minWidth', 'min-h': 'minHeight',
          'max-w': 'maxWidth', 'max-h': 'maxHeight', gap: 'gap', 'gap-x': 'columnGap', 'gap-y': 'rowGap',
          top: 'top', bottom: 'bottom', left: 'left', right: 'right',
        };
        const mapped = propMap[mSp[1]!];
        if (mapped) s[mapped] = val;
      }
      continue;
    }
    if (tok.startsWith('text-')) {
      const rest = tok.slice(5);
      if (TAILWIND_FONT_SIZES[rest]) {
        s.fontSize = TAILWIND_FONT_SIZES[rest]!.fontSize;
        s.lineHeight = TAILWIND_FONT_SIZES[rest]!.lineHeight;
      } else if (TAILWIND_COLORS[rest]) {
        s.color = TAILWIND_COLORS[rest];
      } else {
        const hex = /^\[(#[0-9a-fA-F]{3,8})\]$/.exec(rest);
        if (hex) s.color = hex[1];
      }
      continue;
    }
    if (tok.startsWith('bg-')) {
      const rest = tok.slice(3);
      if (TAILWIND_COLORS[rest]) {
        s.backgroundColor = TAILWIND_COLORS[rest];
      } else {
        const hex = /^\[(#[0-9a-fA-F]{3,8})\]$/.exec(rest);
        if (hex) s.backgroundColor = hex[1];
      }
      continue;
    }
    if (tok.startsWith('border-')) {
      const rest = tok.slice(7);
      if (TAILWIND_COLORS[rest]) {
        s.borderColor = TAILWIND_COLORS[rest];
      } else if (/^\d+$/.test(rest)) {
        s.borderWidth = Number(rest);
      }
      continue;
    }
    if (tok.startsWith('opacity-')) {
      const n = Number(tok.slice(8));
      if (Number.isFinite(n)) s.opacity = n / 100;
    }
  }
  return s;
}

function normalizeHostProps(
  type: string,
  rawProps: Record<string, unknown> | null | undefined,
): Record<string, unknown> {
  if (!rawProps) return {};
  const out: Record<string, unknown> = {};
  const twStyle =
    typeof rawProps.className === 'string' && rawProps.className.trim().length > 0
      ? resolveTailwindClassName(rawProps.className)
      : null;
  for (const [key, value] of Object.entries(rawProps)) {
    if (key === 'children') {
      // Preserve primitive string/number children only if needed; React text instances handle them too
      continue;
    }
    if (key === 'style') {
      const resolvedValue =
        typeof value === 'function'
          ? (() => {
              try {
                return (value as (state: { pressed: boolean }) => unknown)({
                  pressed: Boolean(rawProps.pressed),
                });
              } catch {
                return undefined;
              }
            })()
          : value;
      const flattened = StyleSheet.flatten(
        resolvedValue as Parameters<typeof StyleSheet.flatten>[0],
      );
      const s = { ...(twStyle ?? {}), ...(flattened ? { ...flattened } : {}) } as Record<string, unknown>;
      if (s.position === 'absolute') {
        if (s.left === 0 && s.right === 0 && s.width === undefined) {
          s.width = '100%';
        }
        if (s.top === 0 && s.bottom === 0 && s.height === undefined) {
          s.height = '100%';
        }
      }
      out.style = s;
      continue;
    }
    if (key === 'contentContainerStyle') {
      const flattened = StyleSheet.flatten(value as Parameters<typeof StyleSheet.flatten>[0]);
      out.contentContainerStyle = flattened ? { ...flattened } : undefined;
      continue;
    }
    out[key] = value;
  }
  if (twStyle && !out.style) {
    out.style = { ...twStyle };
  }

  // Apply TouchableOpacity disabled/active opacity semantics
  if (type === 'TouchableOpacity' && (out.disabled || out.pressed === true)) {
    const s = (out.style && typeof out.style === 'object'
      ? { ...(out.style as Record<string, unknown>) }
      : {}) as Record<string, unknown>;
    if (out.pressed === true && s.opacity === undefined) {
      s.opacity = typeof out.activeOpacity === 'number' ? out.activeOpacity : 0.2;
    } else if (out.disabled && s.opacity === undefined) {
      s.opacity = 0.4;
    }
    out.style = s;
  }
  if (type === 'ScrollView') {
    const s = (out.style && typeof out.style === 'object'
      ? { ...(out.style as Record<string, unknown>) }
      : {}) as Record<string, unknown>;
    if (out.horizontal === true && s.flexDirection === undefined) {
      s.flexDirection = 'row';
    }
    if (typeof out.backgroundColor === 'string' && s.backgroundColor === undefined) {
      s.backgroundColor = out.backgroundColor;
    }
    out.style = s;
  }

  return out;
}

// Even tags (2, 4, 6, ...) match React Native Fabric's JS tag allocator
let nextFabricReactTag = 2;
function allocateFabricReactTag(): number {
  const tag = nextFabricReactTag;
  nextFabricReactTag += 2;
  return tag;
}

// Root tags use odd numbers (1, 11, 21, ...) matching React Native Fabric's surface tags
let nextFabricRootTag = 1;
function allocateFabricRootTag(): number {
  const tag = nextFabricRootTag;
  nextFabricRootTag += 10;
  return tag;
}

const ROOT_HOST_CONTEXT = Object.freeze({ isInAParentText: false });
const TEXT_HOST_CONTEXT = Object.freeze({ isInAParentText: true });

let currentUpdatePriority: number = NoEventPriority;
let forceSyncPriority = false;

const fabricHostConfig: Record<string, unknown> = {
  supportsMutation: false,
  supportsPersistence: true,
  supportsHydration: false,
  isPrimaryRenderer: true,
  noTimeout: -1,

  getRootHostContext() {
    return ROOT_HOST_CONTEXT;
  },

  getChildHostContext(
    parentHostContext: { isInAParentText: boolean },
    type: string,
  ) {
    const isText =
      type === 'Text' ||
      type === 'RCTText' ||
      type === 'RCTVirtualText' ||
      type === 'RCTParagraphComponentView';
    if (parentHostContext.isInAParentText === isText) {
      return parentHostContext;
    }
    return isText ? TEXT_HOST_CONTEXT : ROOT_HOST_CONTEXT;
  },

  shouldSetTextContent() {
    return false;
  },

  createInstance(
    type: string,
    props: Record<string, unknown>,
    rootContainer: FabricContainer,
  ): FabricHostInstance {
    const reactTag = allocateFabricReactTag();
    const viewName = normalizeHostViewName(type, props);
    const normalizedProps = normalizeHostProps(type, props);
    const eventTarget: FabricEventTargetRecord = {
      reactTag,
      viewName,
      props: { ...props },
      container: rootContainer,
    };
    const node = rootContainer.ui.createNode(
      reactTag,
      viewName,
      rootContainer.rootTag,
      normalizedProps,
      eventTarget,
    );
    const publicInstance = new ReactFabricHostComponent(reactTag, rootContainer.ui, node);
    return { reactTag, viewName, node, eventTarget, publicInstance };
  },

  createTextInstance(
    text: string,
    rootContainer: FabricContainer,
  ): FabricTextInstance {
    const reactTag = allocateFabricReactTag();
    const eventTarget: FabricEventTargetRecord = {
      reactTag,
      viewName: 'RCTRawText',
      props: { text },
      container: rootContainer,
    };
    const node = rootContainer.ui.createNode(
      reactTag,
      'RCTRawText',
      rootContainer.rootTag,
      { text },
      eventTarget,
    );
    return { reactTag, node, eventTarget };
  },

  appendInitialChild(parentInstance: FabricHostInstance, child: FabricChild): void {
    parentInstance.eventTarget.container.ui.appendChild(parentInstance.node, child.node);
  },

  finalizeInitialChildren(): boolean {
    return false;
  },

  prepareForCommit(): null {
    return null;
  },

  resetAfterCommit(container: FabricContainer): void {
    container.commitVersion += 1;
    if (!container.onCommit && container.commitListeners.size === 0) {
      return;
    }
    const scene = getEnrichedFabricScene(container);
    if (container.onCommit) {
      container.onCommit(scene, container);
    }
    if (container.commitListeners.size > 0) {
      for (const listener of Array.from(container.commitListeners)) {
        listener(scene);
      }
    }
  },

  // Persistent-mode cloning & child-set operations (exact `nativeFabricUIManager` ABI)
  cloneInstance(
    instance: FabricHostInstance,
    type: string,
    oldProps: Record<string, unknown>,
    newProps: Record<string, unknown>,
    keepChildren: boolean,
  ): FabricHostInstance {
    const ui = instance.eventTarget.container.ui;
    const normalizedOldProps = normalizeHostProps(type, oldProps);
    const normalizedNewProps = normalizeHostProps(type, newProps);
    const propsChanged = oldProps !== newProps;

    let nextProps: Record<string, unknown> = normalizedNewProps;
    if (propsChanged) {
      nextProps = { ...normalizedNewProps };
      for (const key of Object.keys(normalizedOldProps)) {
        if (!(key in normalizedNewProps)) {
          nextProps[key] = undefined;
        }
      }
      const oldStyle = normalizedOldProps.style;
      const newStyle = normalizedNewProps.style;
      if (
        oldStyle &&
        typeof oldStyle === 'object' &&
        !Array.isArray(oldStyle) &&
        newStyle &&
        typeof newStyle === 'object' &&
        !Array.isArray(newStyle)
      ) {
        const mergedStyle: Record<string, unknown> = { ...(newStyle as Record<string, unknown>) };
        for (const styleKey of Object.keys(oldStyle as Record<string, unknown>)) {
          if (!(styleKey in mergedStyle)) {
            mergedStyle[styleKey] = undefined;
          }
        }
        nextProps.style = mergedStyle;
      }
    }

    let clonedNode: FabricNodeHandle;
    if (keepChildren) {
      clonedNode = propsChanged
        ? ui.cloneNodeWithNewProps(instance.node, nextProps)
        : ui.cloneNode(instance.node);
    } else {
      clonedNode = propsChanged
        ? ui.cloneNodeWithNewChildrenAndProps(instance.node, nextProps)
        : ui.cloneNodeWithNewChildren(instance.node);
    }

    instance.eventTarget.props = { ...newProps };
    instance.publicInstance._updateNode(clonedNode);

    return {
      reactTag: instance.reactTag,
      viewName: instance.viewName,
      node: clonedNode,
      eventTarget: instance.eventTarget,
      publicInstance: instance.publicInstance,
    };
  },

  cloneHiddenInstance(
    instance: FabricHostInstance,
    type: string,
    props: Record<string, unknown>,
  ): FabricHostInstance {
    const ui = instance.eventTarget.container.ui;
    const normalized = normalizeHostProps(type, props);
    const hiddenStyle = {
      ...((normalized.style as Record<string, unknown>) ?? {}),
      display: 'none',
      position: 'absolute',
      top: 0,
      left: 0,
      width: 0,
      height: 0,
      overflow: 'hidden',
      opacity: 0,
    };
    const clonedNode = ui.cloneNodeWithNewProps(instance.node, {
      ...normalized,
      style: hiddenStyle,
    });
    instance.publicInstance._updateNode(clonedNode);
    return {
      reactTag: instance.reactTag,
      viewName: instance.viewName,
      node: clonedNode,
      eventTarget: instance.eventTarget,
      publicInstance: instance.publicInstance,
    };
  },

  cloneHiddenTextInstance(instance: FabricTextInstance): FabricTextInstance {
    const ui = instance.eventTarget.container.ui;
    const clonedNode = ui.cloneNodeWithNewProps(instance.node, { text: '' });
    return {
      reactTag: instance.reactTag,
      node: clonedNode,
      eventTarget: instance.eventTarget,
    };
  },

  createContainerChildSet(): { children: FabricChild[] } {
    return { children: [] };
  },

  appendChildToContainerChildSet(
    childSet: { children: FabricChild[] },
    child: FabricChild,
  ): void {
    childSet.children.push(child);
  },

  finalizeContainerChildren(): void {
    // No-op: `replaceContainerChildren` builds the native child set and calls `completeRoot`.
  },

  replaceContainerChildren(
    container: FabricContainer,
    newChildren: { children: FabricChild[] },
  ): void {
    container.lastCommittedNodes = newChildren.children.map((c) => c.node);
    const nativeChildSet: FabricChildSet = container.ui.createChildSet(container.rootTag);
    for (const child of newChildren.children) {
      container.ui.appendChildToSet(nativeChildSet, child.node);
    }
    container.ui.completeRoot(container.rootTag, nativeChildSet);
  },

  getPublicInstance(instance: FabricHostInstance): ReactFabricHostComponent {
    return instance.publicInstance;
  },

  scheduleTimeout: setTimeout,
  cancelTimeout: clearTimeout,

  // React 19 (`react-reconciler@0.34`) priority & transition hooks
  resolveUpdatePriority(): number {
    if (forceSyncPriority) return DiscreteEventPriority;
    if (currentUpdatePriority !== NoEventPriority) return currentUpdatePriority;
    return DefaultEventPriority;
  },
  getCurrentUpdatePriority(): number {
    return currentUpdatePriority;
  },
  setCurrentUpdatePriority(newPriority: number): void {
    currentUpdatePriority = newPriority;
  },
  maySuspendCommit(): boolean {
    return false;
  },
  preloadInstance(): boolean {
    return true;
  },
  startSuspendingCommit(): void {},
  suspendInstance(): void {},
  suspendOnActiveViewTransition(): void {},
  waitForCommitToBeReady(): null {
    return null;
  },
  NotPendingTransition: null,
  HostTransitionContext: {
    $$typeof: Symbol.for('react.context'),
    _currentValue: null,
    _currentValue2: null,
    _threadCount: 0,
    Provider: null,
    Consumer: null,
  },
  resetFormInstance(): void {},
  requestPostPaintCallback(callback: (time: number) => void): void {
    queueMicrotask(() => callback(performance.now()));
  },
  shouldAttemptEagerTransition(): boolean {
    return false;
  },
  trackSchedulerEvent(): void {},
  resolveEventType(): null {
    return null;
  },
  resolveEventTimeStamp(): number {
    return -1.1;
  },
  getInstanceFromNode(): null {
    return null;
  },
  beforeActiveInstanceBlur(): void {},
  afterActiveInstanceBlur(): void {},
  prepareScopeUpdate(): void {},
  getInstanceFromScope(): null {
    return null;
  },
  detachDeletedInstance(): void {},
};

const fabricReconciler = ReactReconciler(fabricHostConfig as never);

export function flushFabricSync<R>(fn?: () => R): R {
  const prevPriority = currentUpdatePriority;
  const prevForceSync = forceSyncPriority;
  currentUpdatePriority = DiscreteEventPriority;
  forceSyncPriority = true;
  try {
    const result = fn
      ? fabricReconciler.flushSyncFromReconciler(fn)
      : (fabricReconciler.flushSyncFromReconciler() as unknown as R);
    fabricReconciler.flushSyncWork();
    let guard = 0;
    while (guard < 50) {
      const didFlush = fabricReconciler.flushSyncFromReconciler(() =>
        fabricReconciler.flushPassiveEffects(),
      );
      fabricReconciler.flushSyncWork();
      if (!didFlush) break;
      guard += 1;
    }
    return result;
  } finally {
    forceSyncPriority = prevForceSync;
    currentUpdatePriority = prevPriority;
  }
}

/**
 * Registers the `ReactFabric` synthetic event handler onto `bridge.nativeFabricUIManager`
 * so `FabricEventEmitter` dispatches invoke live React prop callbacks inside `flushSync`.
 */
function wireFabricEventHandler(
  bridge: FabricBridge,
  onAsyncError?: (error: unknown) => void,
): void {
  bridge.nativeFabricUIManager.registerEventHandler((eventTarget, type, payload) => {
    if (!eventTarget || typeof eventTarget !== 'object') return;
    const record = eventTarget as Partial<FabricEventTargetRecord>;
    if (!record.props || typeof record.props !== 'object') return;
    if (record.props.disabled === true) return;

    const propName = FABRIC_EVENT_TO_PROP[type] ?? type;
    const handler = record.props[propName];
    if (typeof handler !== 'function') return;

    const res = flushFabricSync(() => {
      if (propName === 'onChangeText') {
        const textVal =
          typeof payload === 'string'
            ? payload
            : payload &&
                typeof payload === 'object' &&
                typeof (payload as { text?: unknown }).text === 'string'
              ? (payload as { text: string }).text
              : payload &&
                  typeof payload === 'object' &&
                  typeof (payload as { nativeEvent?: { text?: unknown } }).nativeEvent?.text ===
                    'string'
                ? (payload as { nativeEvent: { text: string } }).nativeEvent.text
                : '';
        return (handler as (text: string) => unknown)(textVal);
      }
      return (handler as (arg?: unknown) => unknown)(payload);
    });

    if (res && typeof (res as { then?: unknown }).then === 'function') {
      Promise.resolve(res).catch((err) => {
        if (onAsyncError) {
          onAsyncError(err);
        } else {
          console.error(`[ReactFabric] Unhandled async error in ${propName}:`, err);
        }
      });
    }
  });
}

// ============================================================================
// Public FabricRoot & renderFabricRoot API
// ============================================================================

export interface CreateFabricRootOptions extends LoadReactFabricOptions {
  /** Existing FabricBridge instance (creates a new one if omitted). */
  bridge?: FabricBridge;
  /** Explicit root surface tag (auto-allocated odd tag if omitted). */
  rootTag?: number;
  /** Safe-area insets provided via `SafeAreaInsetsContext` and `FabricBridge`. */
  safeArea?: SafeAreaInsets;
  /** Active device window metrics reported to `Dimensions` / `useWindowDimensions`. */
  window?: WindowMetrics;
  /** Enable React StrictMode (default: false). */
  strictMode?: boolean;
  /** Identifier prefix for React `useId()` (default: 'op-fabric'). */
  identifierPrefix?: string;
  /** Called synchronously after every ReactFabric commit while mounted. */
  onCommit?: (scene: SceneNode | null) => void;
  /** Custom uncaught error handler. */
  onUncaughtError?: (error: unknown, errorInfo: { componentStack?: string | null }) => void;
  /** Custom ErrorBoundary caught error handler. */
  onCaughtError?: (
    error: unknown,
    errorInfo: { componentStack?: string | null; errorBoundary?: unknown },
  ) => void;
  /** Custom recoverable error handler. */
  onRecoverableError?: (error: unknown, errorInfo: { componentStack?: string | null }) => void;
}

export interface FabricRoot {
  readonly bridge: FabricBridge;
  readonly rootTag: number;
  readonly rendererMode: ReactFabricRendererMode;
  readonly resolvedUpstreamPath: string | null;
  readonly upstreamFallbackReason: string | null;
  render(element: ReactNode): SceneNode | null;
  unmount(): void;
  getSceneTree(): SceneNode | null;
  getChildren(): SceneNode[];
  isUnmounted(): boolean;
  getErrors(): readonly FabricErrorRecord[];
  flushSync<R>(fn: () => R): R;
  waitForScene(
    predicate: (scene: SceneNode) => boolean,
    options: { timeoutMs: number },
  ): Promise<SceneNode>;
  dispatchEvent(reactTag: number, type: string, payload?: unknown): boolean;
}

function validateFabricElement(element: unknown): void {
  if (
    element === null ||
    element === undefined ||
    typeof element === 'boolean' ||
    typeof element === 'string' ||
    typeof element === 'number' ||
    typeof element === 'bigint' ||
    isValidElement(element)
  ) {
    return;
  }
  if (Array.isArray(element)) {
    for (const item of element) validateFabricElement(item);
    return;
  }
  throw new TypeError(
    `renderFabricRoot: invalid root element (${typeof element}). Expected a React element or node.`,
  );
}

/**
 * Creates a lifecycle-managed `ReactFabric` root wired directly to `FabricBridge`
 * (`nativeFabricUIManager` -> Yoga `ShadowTree` -> `OPCM` -> `SceneCommitApplier` /
 * `native/compositor/` + `FabricEventEmitter`).
 */
export function createFabricRoot(options: CreateFabricRootOptions = {}): FabricRoot {
  if (options.window) {
    setWindowDimensions(options.window);
  }
  const safeArea = options.safeArea ?? DEFAULT_SAFE_AREA_INSETS;
  const bridge =
    options.bridge ??
    createFabricBridge({
      viewport: options.window
        ? {
            width: options.window.width,
            height: options.window.height,
            scale: options.window.scale,
          }
        : undefined,
      safeAreaInsets: safeArea,
    });

  const loadedRenderer = loadReactFabricRenderer(bridge, options);
  let activeRendererMode: ReactFabricRendererMode = loadedRenderer.mode;
  let activeFallbackReason: string | null = loadedRenderer.upstreamFallbackReason;
  let activeUpstreamModule: UpstreamReactFabricModule | null = loadedRenderer.upstreamModule;

  const rootTag = options.rootTag ?? allocateFabricRootTag();
  const container: FabricContainer = {
    rootTag,
    bridge,
    ui: bridge.nativeFabricUIManager,
    unmounted: false,
    commitVersion: 0,
    errors: [],
    safeArea,
    onCommit: options.onCommit ? (scene) => options.onCommit!(scene) : undefined,
    commitListeners: new Set(),
  };

  const onUncaughtError = (
    error: unknown,
    errorInfo: { componentStack?: string | null },
  ) => {
    container.errors.push({
      kind: 'uncaught',
      error,
      componentStack: errorInfo?.componentStack,
    });
    options.onUncaughtError?.(error, errorInfo);
  };

  const onAsyncEventError = (error: unknown) => {
    onUncaughtError(error, { componentStack: null });
  };

  // Only wire the vendored event handler eagerly when using the vendored host;
  // when upstream is active, avoid overwriting any handler registered by upstream.
  if (activeRendererMode !== 'upstream') {
    wireFabricEventHandler(bridge, onAsyncEventError);
  }

  const onCaughtError = (
    error: unknown,
    errorInfo: { componentStack?: string | null; errorBoundary?: unknown },
  ) => {
    container.errors.push({
      kind: 'caught',
      error,
      componentStack: errorInfo?.componentStack,
    });
    options.onCaughtError?.(error, errorInfo);
  };

  const onRecoverableError = (
    error: unknown,
    errorInfo: { componentStack?: string | null },
  ) => {
    container.errors.push({
      kind: 'recoverable',
      error,
      componentStack: errorInfo?.componentStack,
    });
    options.onRecoverableError?.(error, errorInfo);
  };

  let fiberRoot: ReturnType<typeof fabricReconciler.createContainer> | null = null;
  const ensureVendoredFiberRoot = () => {
    if (!fiberRoot) {
      fiberRoot = fabricReconciler.createContainer(
        container,
        ConcurrentRoot,
        null,
        Boolean(options.strictMode),
        null,
        options.identifierPrefix ?? 'op-fabric',
        onUncaughtError,
        onCaughtError,
        onRecoverableError,
        () => {},
        null,
      );
      setAnimationFrameBatcher((run) => flushFabricSync(run));
    }
    return fiberRoot;
  };

  const getSceneTree = (): SceneNode | null => {
    if (container.unmounted) return null;
    return getEnrichedFabricScene(container);
  };

  const notifyCommitListeners = (scene: SceneNode | null): void => {
    container.commitVersion += 1;
    if (container.onCommit) {
      container.onCommit(scene, container);
    }
    if (container.commitListeners.size > 0) {
      for (const listener of Array.from(container.commitListeners)) {
        listener(scene);
      }
    }
  };

  return {
    bridge,
    rootTag,
    get rendererMode(): ReactFabricRendererMode {
      return activeRendererMode;
    },
    resolvedUpstreamPath: loadedRenderer.resolvedUpstreamPath,
    get upstreamFallbackReason(): string | null {
      return activeFallbackReason;
    },

    render(element: ReactNode): SceneNode | null {
      if (container.unmounted) {
        throw new Error('Cannot render into an unmounted FabricRoot');
      }
      validateFabricElement(element);
      const wrapped = createElement(
        SafeAreaInsetsContext.Provider,
        { value: container.safeArea },
        element,
      );

      if (activeRendererMode === 'upstream' && activeUpstreamModule) {
        try {
          withFabricBridgeGlobals(bridge, () => {
            activeUpstreamModule!.render(wrapped, rootTag, null, true);
          });
          if (!bridge.eventEmitter.hasHandler()) {
            wireFabricEventHandler(bridge, onAsyncEventError);
          }
          const scene = getSceneTree();
          notifyCommitListeners(scene);
          return scene;
        } catch (err) {
          // Upstream renderer threw at runtime (e.g. missing RN native bindings in synthetic host):
          // cleanly fall back to vendored-fabric-host and update rendererMode accurately.
          activeRendererMode = 'vendored-fabric-host';
          activeFallbackReason = err instanceof Error ? err.message : String(err);
          activeUpstreamModule = null;
          if (bridge.getLayerIdForTag(rootTag) !== undefined || bridge.getStats().mountedTags > 0) {
            bridge.nativeFabricUIManager.completeRoot(rootTag, []);
          }
          wireFabricEventHandler(bridge, onAsyncEventError);
        }
      }

      const vendoredRoot = ensureVendoredFiberRoot();
      flushFabricSync(() => {
        fabricReconciler.updateContainerSync(wrapped, vendoredRoot, null, null);
      });
      return getSceneTree();
    },

    unmount(): void {
      if (container.unmounted) return;
      if (activeRendererMode === 'upstream' && activeUpstreamModule) {
        try {
          withFabricBridgeGlobals(bridge, () => {
            if (typeof activeUpstreamModule!.unmountComponentAtNode === 'function') {
              activeUpstreamModule!.unmountComponentAtNode(rootTag);
            } else if (typeof activeUpstreamModule!.stopSurface === 'function') {
              activeUpstreamModule!.stopSurface(rootTag);
            }
          });
        } catch {
          // Best-effort upstream unmount; completeRoot(rootTag, []) below guarantees cleanup.
        }
      } else if (fiberRoot !== null) {
        const vendoredRoot = fiberRoot;
        flushFabricSync(() => {
          fabricReconciler.updateContainerSync(null, vendoredRoot, null, null);
        });
      }
      // Ensure completeRoot(rootTag, []) tears down any remaining shadow nodes for this root
      if (bridge.getLayerIdForTag(rootTag) !== undefined || bridge.getStats().mountedTags > 0) {
        bridge.nativeFabricUIManager.completeRoot(rootTag, []);
      }
      container.unmounted = true;
      container.commitListeners.clear();
    },

    getSceneTree,

    getChildren(): SceneNode[] {
      const root = getSceneTree();
      if (!root) return [];
      return Array.isArray(root.children) ? [...root.children] : [root];
    },

    isUnmounted(): boolean {
      return container.unmounted;
    },

    getErrors(): readonly FabricErrorRecord[] {
      return container.errors;
    },

    flushSync<R>(fn: () => R): R {
      return flushFabricSync(fn);
    },

    waitForScene(
      predicate: (scene: SceneNode) => boolean,
      waitOptions: { timeoutMs: number },
    ): Promise<SceneNode> {
      const current = getSceneTree();
      if (current && predicate(current)) {
        return Promise.resolve(current);
      }
      return new Promise<SceneNode>((resolve, reject) => {
        const timer = setTimeout(() => {
          container.commitListeners.delete(listener);
          reject(
            new Error(
              `FabricRoot.waitForScene timed out after ${waitOptions.timeoutMs}ms`,
            ),
          );
        }, waitOptions.timeoutMs);

        const listener = (scene: SceneNode | null) => {
          if (scene && predicate(scene)) {
            clearTimeout(timer);
            container.commitListeners.delete(listener);
            resolve(scene);
          }
        };
        container.commitListeners.add(listener);
      });
    },

    dispatchEvent(reactTag: number, type: string, payload?: unknown): boolean {
      return bridge.dispatchEventByTag(reactTag, type, payload);
    },
  };
}

/**
 * Convenience helper: creates a `FabricRoot` and synchronously renders `element` through
 * `ReactFabric` -> `nativeFabricUIManager` -> Yoga `ShadowTree` -> `OPCM`.
 */
export function renderFabricRoot(
  element: ReactNode,
  options: CreateFabricRootOptions = {},
): FabricRoot {
  const root = createFabricRoot(options);
  root.render(element);
  return root;
}

/**
 * Renders `element` into a temporary `FabricRoot`, returns the committed `SceneNode`,
 * and unmounts cleanly. Drop-in replacement for legacy `renderToSceneTree`.
 */
export function renderToFabricSceneTree(
  element: ReactNode,
  options: CreateFabricRootOptions = {},
): SceneNode | null {
  const root = renderFabricRoot(element, options);
  try {
    return root.getSceneTree();
  } finally {
    root.unmount();
  }
}

// ============================================================================
// Upstream React Native Direct E2E (`RN$AppRegistry` -> `nativeFabricUIManager`)
// ============================================================================

export type RNAppComponentProvider = () => React.ComponentType<any>;

export interface UpstreamRNAppRegistry {
  registerComponent(appKey: string, componentProvider: RNAppComponentProvider): string;
  registerRunnable(appKey: string, run: (appParameters: Record<string, unknown>) => void): string;
  runApplication(
    appKey: string,
    appParameters?: { rootTag?: number; initialProps?: Record<string, unknown> }
  ): FabricRoot | null;
  unmountApplicationComponentAtRootTag(rootTag: number): void;
  getAppKeys(): string[];
  getMountedRoot(rootTag: number): FabricRoot | null;
}

/**
 * Installs `globalThis.RN$AppRegistry` wired directly to `createFabricRoot` +
 * `nativeFabricUIManager`, enabling apps loading upstream `node_modules/react-native`
 * to register and mount surfaces end-to-end.
 */
export function installUpstreamRNAppRegistry(
  defaultOptions: CreateFabricRootOptions = {}
): UpstreamRNAppRegistry {
  const components = new Map<string, RNAppComponentProvider>();
  const runnables = new Map<string, (appParameters: Record<string, unknown>) => void>();
  const mountedRoots = new Map<number, FabricRoot>();
  let nextRootTag = 11;

  const registry: UpstreamRNAppRegistry = {
    registerComponent(appKey, componentProvider) {
      components.set(appKey, componentProvider);
      return appKey;
    },
    registerRunnable(appKey, run) {
      runnables.set(appKey, run);
      return appKey;
    },
    runApplication(appKey, appParameters = {}) {
      const rootTag = appParameters.rootTag ?? nextRootTag++;
      const provider = components.get(appKey);
      if (provider) {
        const existing = mountedRoots.get(rootTag);
        if (existing) existing.unmount();
        const Comp = provider();
        const root = createFabricRoot({
          ...defaultOptions,
          rootTag,
        });
        root.render(createElement(Comp, appParameters.initialProps ?? {}));
        mountedRoots.set(rootTag, root);
        return root;
      }
      const runnable = runnables.get(appKey);
      if (runnable) {
        runnable({ rootTag, initialProps: appParameters.initialProps ?? {} });
        return mountedRoots.get(rootTag) ?? null;
      }
      throw new Error(`RN$AppRegistry: Application "${appKey}" has not been registered.`);
    },
    unmountApplicationComponentAtRootTag(rootTag) {
      const root = mountedRoots.get(rootTag);
      if (root) {
        root.unmount();
        mountedRoots.delete(rootTag);
      }
    },
    getAppKeys() {
      return Array.from(new Set([...components.keys(), ...runnables.keys()])).sort();
    },
    getMountedRoot(rootTag) {
      return mountedRoots.get(rootTag) ?? null;
    },
  };

  (globalThis as Record<string, unknown>).RN$AppRegistry = registry;
  return registry;
}
