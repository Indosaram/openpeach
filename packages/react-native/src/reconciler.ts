/**
 * @openpeach/react-native — React Fiber Reconciler -> OpenPeach Scene IR
 *
 * Implements a complete `react-reconciler` mutation-mode HostConfig that
 * creates, appends, inserts, updates, reorders, and removes OpenPeach
 * `SceneNode` instances directly compatible with `@openpeach/core`.
 */

import { createContext, createElement, isValidElement, type ReactNode } from 'react';
import ReactReconciler from 'react-reconciler';
import {
  ConcurrentRoot,
  DefaultEventPriority,
  DiscreteEventPriority,
  NoEventPriority,
} from 'react-reconciler/constants';
import {
  AnimatedNode,
  DEFAULT_SAFE_AREA_INSETS,
  SafeAreaInsetsContext,
  setWindowDimensions,
  StyleSheet,
  type SceneNode,
  type SceneStyle,
  type StyleProp,
  type WindowMetrics,
} from './index.ts';
import {
  isReanimatedStyleHandle,
  isSharedValue,
  type ReanimatedStyleHandle,
} from './bridges/reanimated.ts';
import type { SafeAreaInsets } from '../../core/src/device-presets.ts';
import { parseColorRGBA } from '../../core/src/color.ts';
import { setAnimationFrameBatcher } from './animated.ts';

// ============================================================================
// Types
// ============================================================================

export type OpenPeachHostType = string;

export type OpenPeachHostProps = Record<string, any>;

export interface OpenPeachHostContext {
  inText: boolean;
}

export interface OpenPeachErrorRecord {
  kind: 'uncaught' | 'caught' | 'recoverable';
  error: unknown;
  componentStack?: string | null;
}

export interface OpenPeachContainer {
  children: SceneNode[];
  unmounted: boolean;
  commitVersion: number;
  errors: OpenPeachErrorRecord[];
  /** Safe-area insets applied by `SafeAreaView` (the active device profile's `safeArea`). */
  safeArea: SafeAreaInsets;
  onCommit?: (scene: SceneNode | null, container: OpenPeachContainer) => void;
  /** Pending `waitForScene` checks, run after every commit. */
  commitListeners: Set<(scene: SceneNode | null) => void>;
}

export interface CreateOpenPeachRootOptions {
  /** Called synchronously after every React commit while the root is mounted. */
  onCommit?: (scene: SceneNode | null, container: OpenPeachContainer) => void;
  /**
   * Safe-area insets of the active device profile, applied as `SafeAreaView` padding
   * (default: the `iphone-17-pro` preset's `safeArea`).
   */
  safeArea?: SafeAreaInsets;
  /** Active device size reported to the app through `Dimensions` / `useWindowDimensions`. */
  window?: WindowMetrics;
  /** Enable React StrictMode on the Fiber root (default: false). */
  strictMode?: boolean;
  /** Identifier prefix for React `useId()` (default: 'op'). */
  identifierPrefix?: string;
  /** Custom uncaught error handler. */
  onUncaughtError?: (error: unknown, errorInfo: { componentStack?: string | null }) => void;
  /** Custom ErrorBoundary caught error handler. */
  onCaughtError?: (
    error: unknown,
    errorInfo: { componentStack?: string | null; errorBoundary?: unknown }
  ) => void;
  /** Custom recoverable error handler. */
  onRecoverableError?: (error: unknown, errorInfo: { componentStack?: string | null }) => void;
}

export interface OpenPeachRoot {
  /** Render a React element tree into the OpenPeach Scene IR container synchronously. */
  render(element: ReactNode): SceneNode | null;
  /** Unmount the React tree, flush all useEffect cleanups, and detach the container. */
  unmount(): void;
  /** Return the current root SceneNode (or a synthetic View wrapper for multi-root children, or null). */
  getSceneTree(): SceneNode | null;
  /** Return a shallow copy of top-level SceneNode children in the container. */
  getChildren(): SceneNode[];
  /** Return true if this root has been unmounted. */
  isUnmounted(): boolean;
  /** Return recorded React errors for diagnostics. */
  getErrors(): readonly OpenPeachErrorRecord[];
  /** Execute a state update callback and synchronously flush renders + passive effects. */
  flushSync<R>(fn: () => R): R;
  /**
   * Resolves with the scene once the current tree, or the tree of a later commit, satisfies
   * `predicate`; rejects if no commit does within `timeoutMs`.
   */
  waitForScene(predicate: (scene: SceneNode) => boolean, options: { timeoutMs: number }): Promise<SceneNode>;
  /** Underlying container state. */
  readonly container: OpenPeachContainer;
}

// ============================================================================
// Internal WeakMaps & Helpers
// ============================================================================

const ROOT_HOST_CONTEXT: OpenPeachHostContext = Object.freeze({ inText: false });
const TEXT_HOST_CONTEXT: OpenPeachHostContext = Object.freeze({ inText: true });

const parentMap = new WeakMap<SceneNode, SceneNode>();
const explicitA11yLabelMap = new WeakMap<SceneNode, boolean>();
/** Visible (pre-hide) style of instances hidden by Suspense; presence marks the node hidden. */
const hiddenStyleMap = new WeakMap<SceneNode, SceneStyle>();
/** Children array that currently holds each node (O(1) membership checks). */
const childListMap = new WeakMap<SceneNode, SceneNode[]>();
/** Inner content container of ScrollViews that have a `contentContainerStyle`. */
const scrollContentMap = new WeakMap<SceneNode, SceneNode>();
/** Safe-area insets of the root a `SafeAreaView` instance was created in. */
const instanceSafeAreaMap = new WeakMap<SceneNode, SafeAreaInsets>();
const reanimatedStyleUnsubs = new WeakMap<SceneNode, Array<() => void>>();

/**
 * Style overlay emulating RN `display: 'none'` for Suspense-hidden instances: the
 * node leaves the flow (absolute, zero-size), and opacity 0 makes `hitTest` skip
 * its whole subtree.
 */
const HIDDEN_INSTANCE_STYLE: SceneStyle = Object.freeze({
  position: 'absolute',
  top: 0,
  left: 0,
  width: 0,
  height: 0,
  overflow: 'hidden',
  opacity: 0,
});

/** Assigns a node's visible style, keeping the hidden overlay while Suspense hides it. */
function commitNodeStyle(node: SceneNode, style: SceneStyle): void {
  if (hiddenStyleMap.has(node)) {
    hiddenStyleMap.set(node, style);
    node.style = { ...style, ...HIDDEN_INSTANCE_STYLE };
  } else {
    node.style = style;
  }
}

function hideNode(node: SceneNode): void {
  if (!hiddenStyleMap.has(node)) {
    hiddenStyleMap.set(node, node.style);
  }
  node.style = { ...hiddenStyleMap.get(node), ...HIDDEN_INSTANCE_STYLE };
}

function unhideNode(node: SceneNode): void {
  const visible = hiddenStyleMap.get(node);
  if (visible === undefined) return;
  hiddenStyleMap.delete(node);
  node.style = visible;
}

function clearReanimatedSubscriptions(node: SceneNode): void {
  const unsubs = reanimatedStyleUnsubs.get(node);
  if (unsubs) {
    for (const u of unsubs) u();
    reanimatedStyleUnsubs.delete(node);
  }
}

function parseAngleToRadians(raw: unknown): number | undefined {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return raw;
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (trimmed.endsWith('deg')) {
      const deg = Number(trimmed.slice(0, -3));
      return Number.isFinite(deg) ? (deg * Math.PI) / 180 : undefined;
    }
    if (trimmed.endsWith('rad')) {
      const rad = Number(trimmed.slice(0, -3));
      return Number.isFinite(rad) ? rad : undefined;
    }
    const num = Number(trimmed);
    return Number.isFinite(num) ? num : undefined;
  }
  return undefined;
}

function unwrapAnimatedScalar(v: unknown): unknown {
  if (v instanceof AnimatedNode) return v.__getValue();
  if (isSharedValue(v)) return v.value;
  return v;
}

/**
 * Composes an RN `transform` array in list order (each entry post-multiplied, about
 * the view center, exactly like RN's matrix composition) and decomposes the result
 * into the Scene IR transform `p' = anchor + R(rotate) * S(scaleX, scaleY) * (p - anchor) + t`.
 *
 * So `[{ scale: 2 }, { translateX: 10 }]` yields `translateX: 20`, and a translate
 * after a rotate moves along the rotated axes. Limits: only translateX/Y, scale,
 * scaleX/Y and rotate/rotateZ are supported (skew, perspective, matrix and 3D
 * rotations are ignored), and any shear produced by a non-uniform scale applied
 * before a rotation is dropped because the Scene IR has no skew component.
 */
function applyTransformArrayToStyle(transform: unknown, out: SceneStyle): void {
  if (!Array.isArray(transform)) return;
  // Affine matrix [[a, c, tx], [b, d, ty]] accumulated as M = M1 * M2 * ... * Mn
  let a = 1;
  let b = 0;
  let c = 0;
  let d = 1;
  let tx = 0;
  let ty = 0;
  let hasTranslate = false;
  let hasRotate = false;
  let hasAxisScale = false;
  let hasScale = false;
  const translate = (dx: number, dy: number) => {
    tx += a * dx + c * dy;
    ty += b * dx + d * dy;
    hasTranslate = true;
  };
  const scaleBy = (sx: number, sy: number) => {
    a *= sx;
    b *= sx;
    c *= sy;
    d *= sy;
  };
  for (const entry of transform) {
    if (!entry || typeof entry !== 'object') continue;
    for (const [key, rawVal] of Object.entries(entry as Record<string, unknown>)) {
      const val = unwrapAnimatedScalar(rawVal);
      if (key === 'translateX' && typeof val === 'number' && Number.isFinite(val)) {
        translate(val, 0);
      } else if (key === 'translateY' && typeof val === 'number' && Number.isFinite(val)) {
        translate(0, val);
      } else if (key === 'scale' && typeof val === 'number' && Number.isFinite(val)) {
        scaleBy(val, val);
        hasScale = true;
      } else if (key === 'scaleX' && typeof val === 'number' && Number.isFinite(val)) {
        scaleBy(val, 1);
        hasAxisScale = true;
      } else if (key === 'scaleY' && typeof val === 'number' && Number.isFinite(val)) {
        scaleBy(1, val);
        hasAxisScale = true;
      } else if (
        (key === 'rotate' || key === 'rotateZ') &&
        (typeof val === 'number' || typeof val === 'string')
      ) {
        const rad = parseAngleToRadians(val);
        if (rad !== undefined) {
          const cos = Math.cos(rad);
          const sin = Math.sin(rad);
          const na = a * cos + c * sin;
          const nb = b * cos + d * sin;
          c = c * cos - a * sin;
          d = d * cos - b * sin;
          a = na;
          b = nb;
          hasRotate = true;
        }
      }
    }
  }

  let rotate = 0;
  let sx = a;
  let sy = d;
  if (hasRotate) {
    rotate = Math.atan2(b, a);
    sx = Math.hypot(a, b);
    sy = sx === 0 ? Math.hypot(c, d) : (a * d - b * c) / sx;
  }

  if (hasTranslate) {
    out.translateX = (typeof out.translateX === 'number' ? out.translateX : 0) + tx;
    out.translateY = (typeof out.translateY === 'number' ? out.translateY : 0) + ty;
  }
  if (hasRotate) {
    out.rotate = (typeof out.rotate === 'number' ? out.rotate : 0) + rotate;
  }
  if (hasAxisScale || (hasScale && Math.abs(sx - sy) > 1e-9)) {
    out.scaleX = (typeof out.scaleX === 'number' ? out.scaleX : 1) * sx;
    out.scaleY = (typeof out.scaleY === 'number' ? out.scaleY : 1) * sy;
  } else if (hasScale) {
    out.scale = (typeof out.scale === 'number' ? out.scale : 1) * sx;
  }
}

function collectReanimatedStyleHandles(
  style: unknown,
  out: ReanimatedStyleHandle[] = []
): ReanimatedStyleHandle[] {
  if (!style) return out;
  if (Array.isArray(style)) {
    for (const item of style) {
      collectReanimatedStyleHandles(item, out);
    }
    return out;
  }
  if (isReanimatedStyleHandle(style)) {
    out.push(style);
  }
  return out;
}

let currentUpdatePriority: number = NoEventPriority;
let forceSyncPriority = false;

function normalizeSceneType(type: string): SceneNode['type'] {
  switch (type) {
    case 'View':
    case 'SafeAreaView':
    case 'StatusBar':
      return 'View';
    case 'Text':
    case 'span':
    case 'p':
      return 'Text';
    case 'Button':
    case 'TouchableOpacity':
    case 'Pressable':
      return 'Button';
    case 'TextInput':
      return 'TextInput';
    case 'ScrollView':
      return 'ScrollView';
    case 'Image':
      return 'Image';
    default:
      return 'View';
  }
}

const SAFE_AREA_IGNORED_PADDING = [
  'padding',
  'paddingVertical',
  'paddingHorizontal',
  'paddingTop',
  'paddingBottom',
  'paddingLeft',
  'paddingRight',
] as const;

function resolveStyleProp(style?: StyleProp<SceneStyle>): SceneStyle {
  const flat = StyleSheet.flatten(style);
  const resolved: SceneStyle = {};
  for (const [k, rawVal] of Object.entries(flat)) {
    if (k === '__openpeach_reanimated_style__' || k === 'evaluate' || k === 'subscribe' || k === 'dispose') {
      continue;
    }
    if (k === 'transform' && Array.isArray(rawVal)) {
      applyTransformArrayToStyle(rawVal, resolved);
      resolved.transform = rawVal;
      continue;
    }
    const v = unwrapAnimatedScalar(rawVal);
    if (k === 'rotate' && typeof v === 'string') {
      const rad = parseAngleToRadians(v);
      if (rad !== undefined) {
        resolved.rotate = rad;
      }
      continue;
    }
    resolved[k] = v;
  }
  resolveYogaLtrEdgesAndFlex(resolved);
  resolveLayerShadow(resolved);
  resolveBorderCurve(resolved);
  return resolved;
}

/**
 * RCTView sets `layer.cornerCurve` from `borderCurve`: continuous only for 'continuous', otherwise
 * CALayer's circular default, at every radius.
 */
function resolveBorderCurve(style: SceneStyle): void {
  const record = style as Record<string, unknown>;
  const borderCurve = record.borderCurve;
  delete record.borderCurve;
  if (typeof style.borderRadius === 'number' && style.borderRadius > 0) {
    style.cornerCurve = borderCurve === 'continuous' ? 'continuous' : 'circular';
  }
}

/**
 * RCTView hands the shadow props to its CALayer: `shadowOpacity` (CALayer default 0, so a lone
 * `shadowColor` casts nothing) scales the colour's alpha, `shadowOffset` is a { width, height }
 * object (CALayer default 0, -3) and `shadowRadius` defaults to 3.
 */
function resolveLayerShadow(style: SceneStyle): void {
  const record = style as Record<string, unknown>;
  if (record.shadowColor === undefined && record.shadowOpacity === undefined && record.shadowOffset === undefined) {
    return;
  }
  const opacity = typeof record.shadowOpacity === 'number' ? record.shadowOpacity : 0;
  const offset = record.shadowOffset as { width?: number; height?: number } | undefined;
  delete record.shadowOpacity;
  delete record.shadowOffset;
  if (typeof record.shadowColor !== 'string' || opacity <= 0) {
    delete record.shadowColor;
    delete record.shadowRadius;
    return;
  }
  const [r, g, b, a] = parseColorRGBA(record.shadowColor);
  record.shadowColor = `rgba(${Math.round(r * 255)}, ${Math.round(g * 255)}, ${Math.round(b * 255)}, ${a * Math.min(1, opacity)})`;
  record.shadowOffsetX = offset?.width ?? 0;
  record.shadowOffsetY = offset?.height ?? -3;
  record.shadowRadius = typeof record.shadowRadius === 'number' ? record.shadowRadius : 3;
}

/**
 * Yoga resolves `*Start` / `*End` edges by layout direction (LTR here, as I18nManager reports) and
 * lets them win over Left / Right; and `flexGrow: g` on a zero `flexBasis` is exactly `flex: g`
 * (YGResolveFlexGrow / YGNodeResolveFlexBasis), the form the layout engine distributes.
 */
function resolveYogaLtrEdgesAndFlex(style: SceneStyle): void {
  const edges: Array<[string, string]> = [
    ['marginStart', 'marginLeft'],
    ['marginEnd', 'marginRight'],
    ['paddingStart', 'paddingLeft'],
    ['paddingEnd', 'paddingRight'],
    ['start', 'left'],
    ['end', 'right'],
  ];
  const record = style as Record<string, unknown>;
  for (const [logical, physical] of edges) {
    const value = record[logical];
    if (typeof value !== 'number') continue;
    record[physical] = value;
    delete record[logical];
  }
  if (record.flexBasis === 0 && typeof record.flexGrow === 'number' && record.flexGrow > 0) {
    record.flex = record.flexGrow;
  }
}

function collectTextContent(node: SceneNode): string {
  if (node.children.length === 0) {
    return node.text ?? '';
  }
  let out = '';
  for (const child of node.children) {
    out += collectTextContent(child);
  }
  return out;
}

function recursiveAccessibilityLabel(node: SceneNode): string | undefined {
  const labels: string[] = [];
  const visit = (n: SceneNode) => {
    for (const child of n.children) {
      if (child.type === 'Text') {
        if (child.accessibilityLabel) labels.push(child.accessibilityLabel);
      } else {
        visit(child);
      }
    }
  };
  visit(node);
  return labels.length > 0 ? labels.join(' ') : undefined;
}

function syncTextAncestors(node: SceneNode | undefined): void {
  let current = node;
  while (current && current.type === 'Text') {
    const combined = collectTextContent(current);
    current.text = combined;
    if (!explicitA11yLabelMap.get(current)) {
      current.accessibilityLabel = combined;
    }
    current = parentMap.get(current);
  }
}

/** Index of `child` in `list`, scanning from the end (appends/removals cluster there). */
function indexInList(list: SceneNode[], child: SceneNode): number {
  if (childListMap.get(child) !== list) return -1;
  return list.lastIndexOf(child);
}

function appendChildToList(list: SceneNode[], child: SceneNode): void {
  const existingIdx = indexInList(list, child);
  if (existingIdx !== -1) {
    list.splice(existingIdx, 1);
  }
  list.push(child);
  childListMap.set(child, list);
}

function insertChildBeforeInList(
  list: SceneNode[],
  child: SceneNode,
  beforeChild: SceneNode
): void {
  const existingIdx = indexInList(list, child);
  if (existingIdx !== -1) {
    list.splice(existingIdx, 1);
  }
  const beforeIdx = indexInList(list, beforeChild);
  if (beforeIdx !== -1) {
    list.splice(beforeIdx, 0, child);
  } else {
    list.push(child);
  }
  childListMap.set(child, list);
}

function removeChildFromList(list: SceneNode[], child: SceneNode): void {
  const idx = indexInList(list, child);
  if (idx !== -1) {
    list.splice(idx, 1);
    childListMap.delete(child);
  }
}

/** Children array React mutates for `parent` (a ScrollView's inner content container, if any). */
function hostChildList(parent: SceneNode): SceneNode[] {
  return (scrollContentMap.get(parent) ?? parent).children;
}

/**
 * Applies RN `contentContainerStyle` to an inner content container (like RCTScrollContentView)
 * instead of the ScrollView's own frame, moving the hosted children between the two.
 */
function syncScrollContentContainer(node: SceneNode, props: OpenPeachHostProps): void {
  const existing = scrollContentMap.get(node);
  if (node.type !== 'ScrollView' || props.contentContainerStyle == null) {
    if (existing) {
      node.children = existing.children;
      scrollContentMap.delete(node);
      for (const child of node.children) parentMap.set(child, node);
    }
    return;
  }
  const contentStyle: SceneStyle = {
    flexDirection: props.horizontal ? 'row' : 'column',
    ...resolveStyleProp(props.contentContainerStyle),
  };
  if (existing) {
    existing.style = contentStyle;
    return;
  }
  const content: SceneNode = {
    type: 'View',
    style: contentStyle,
    children: node.children,
  };
  node.children = [content];
  scrollContentMap.set(node, content);
}

function extractFiberKey(internalHandle: any): string | undefined {
  if (internalHandle && typeof internalHandle.key === 'string') {
    return internalHandle.key;
  }
  return undefined;
}

function isDirectTextChild(type: string, props: OpenPeachHostProps): boolean {
  if (normalizeSceneType(type) !== 'Text') {
    return false;
  }
  const ch = props?.children;
  return typeof ch === 'string' || typeof ch === 'number';
}

function applyPropsToSceneNode(
  node: SceneNode,
  rawType: string,
  props: OpenPeachHostProps,
  fiberKey?: string
): void {
  const sceneType = normalizeSceneType(rawType);
  node.type = sceneType;

  // Key: prefer explicit fiber key if present, else props.key
  if (fiberKey !== undefined) {
    node.key = fiberKey;
  } else if (props.key !== undefined) {
    node.key = String(props.key);
  } else {
    node.key = undefined;
  }

  node.testID = props.testID;
  node.disabled = props.disabled;
  node.placeholder = props.placeholder;
  node.scrollOffset = sceneType === 'ScrollView' ? (props.scrollOffset ?? 0) : props.scrollOffset;
  node.svgPath = props.svgPath;
  if (props.vectorDrawList !== undefined) {
    node.vectorDrawList = props.vectorDrawList;
    node.props = { ...(node.props ?? {}), vectorDrawList: props.vectorDrawList };
  } else {
    node.vectorDrawList = undefined;
    if (node.props && 'vectorDrawList' in node.props) {
      const { vectorDrawList: _removed, ...restProps } = node.props;
      node.props = Object.keys(restProps).length > 0 ? restProps : undefined;
    }
  }

  // Image source & contentMode normalization
  if (sceneType === 'Image') {
    const source = props.source;
    node.imagePath =
      props.imagePath ??
      (typeof source === 'string'
        ? source
        : source && typeof source === 'object' && typeof source.uri === 'string'
          ? source.uri
          : undefined);
    node.imageBase64 = props.imageBase64;
    node.imageBytes = props.imageBytes;
    const rawMode = props.contentMode ?? props.contentFit ?? props.resizeMode ?? 'cover';
    node.contentMode =
      rawMode === 'contain' || rawMode === 'scale-down'
        ? 'contain'
        : rawMode === 'stretch' || rawMode === 'fill'
          ? 'fill'
          : 'cover';
  } else {
    node.contentMode = props.contentMode ?? props.resizeMode;
    node.imagePath = props.imagePath;
    node.imageBase64 = props.imageBase64;
    node.imageBytes = props.imageBytes;
  }

  // Event handlers (respect disabled for interactive press handlers)
  const isDisabled = Boolean(props.disabled);
  node.onPress = isDisabled ? undefined : props.onPress;
  node.onPressIn = isDisabled ? undefined : props.onPressIn;
  node.onPressOut = isDisabled ? undefined : props.onPressOut;
  node.onLongPress = isDisabled ? undefined : props.onLongPress;
  node.onPanStart = isDisabled ? undefined : props.onPanStart;
  node.onPanMove = isDisabled ? undefined : props.onPanMove;
  node.onPanEnd = isDisabled ? undefined : props.onPanEnd;
  node.onSwipe = isDisabled ? undefined : props.onSwipe;
  node.onChangeText = props.onChangeText;
  node.onScroll = props.onScroll;
  node.gesture = isDisabled ? undefined : props.gesture;

  // Bind live Reanimated style subscriptions so FrameLoop ticks update SceneNode.style synchronously
  clearReanimatedSubscriptions(node);
  const rawStyleProp =
    typeof props.style === 'function'
      ? props.style({ pressed: Boolean(props.pressed) && !isDisabled })
      : props.style;
  const reanimatedHandles = collectReanimatedStyleHandles(rawStyleProp);
  const resolvedStyle = resolveStyleProp(rawStyleProp);

  if (rawType === 'SafeAreaView') {
    const insets =
      (props.safeAreaInsets as SafeAreaInsets | undefined) ??
      instanceSafeAreaMap.get(node) ??
      DEFAULT_SAFE_AREA_INSETS;
    // RCTSafeAreaShadowView ignores padding styles: its padding is the window insets its frame
    // overlaps. Start from the full insets (exact for a full-window view); the renderer refines them
    // from the laid-out frame (resolveSafeAreaViewInsets).
    const style: SceneStyle = { flexDirection: 'column', ...resolvedStyle };
    for (const key of SAFE_AREA_IGNORED_PADDING) delete (style as Record<string, unknown>)[key];
    node.style = {
      ...style,
      paddingTop: insets.top,
      paddingBottom: insets.bottom,
      paddingLeft: insets.left,
      paddingRight: insets.right,
    };
    node.safeAreaWindowInsets = insets;
  } else if (sceneType === 'View') {
    node.style = {
      flexDirection: 'column',
      ...resolvedStyle,
    };
    if (props.keyboardAvoiding) {
      node.props = {
        ...(node.props ?? {}),
        keyboardAvoiding: props.keyboardAvoiding,
      };
    }
  } else if (sceneType === 'Text') {
    // No default lineHeight: natural CoreText line metrics apply unless the style sets one,
    // in which case RN iOS lays each line out at exactly `lineHeight`.
    node.style = {
      fontSize: 14,
      color: '#000000',
      ...resolvedStyle,
    };
  } else if (sceneType === 'ScrollView') {
    node.style = {
      flex: 1,
      overflow: 'hidden',
      flexDirection: props.horizontal ? 'row' : 'column',
      ...(props.backgroundColor ? { backgroundColor: props.backgroundColor } : {}),
      ...resolvedStyle,
    };
  } else if (rawType === 'TouchableOpacity') {
    const activeOpacity = props.activeOpacity ?? 0.2;
    const computedOpacity = isDisabled
      ? 0.4
      : props.pressed
        ? activeOpacity
        : (resolvedStyle.opacity ?? 1);
    node.style = {
      ...resolvedStyle,
      opacity: computedOpacity,
    };
  } else if (sceneType === 'TextInput') {
    const rawVal = props.value ?? props.defaultValue ?? props.text ?? '';
    const valueStr = rawVal === '' ? '' : String(rawVal);
    // On iOS RCTSinglelineTextInputView, non-string `value` (e.g. numeric 0) renders placeholder
    const hasNonStringValue = props.value !== undefined && typeof props.value !== 'string';
    const showingPlaceholder = (valueStr.length === 0 || hasNonStringValue) && Boolean(props.placeholder);
    const baseDefaults: SceneStyle =
      props.placeholderTextColor || resolvedStyle.backgroundColor || resolvedStyle.borderWidth === 0
        ? {
            backgroundColor: 'transparent',
            fontSize: 15,
            color: showingPlaceholder ? (props.placeholderTextColor ?? '#8E8E93') : '#1C1C1E',
          }
        : {
            paddingVertical: 10,
            paddingHorizontal: 12,
            borderRadius: 10,
            backgroundColor: '#F2F2F7',
            borderColor: '#D1D1D6',
            borderWidth: 1,
            fontSize: 15,
            color: '#1C1C1E',
          };
    // On iOS, UITextField with secureTextEntry=true places its text layer behind
    // kCAWindowServerDisableUpdateMask, so captures redact non-empty secure values
    // while still drawing the field chrome and empty-state placeholder.
    const secureRedacted = props.secureTextEntry === true && !showingPlaceholder && valueStr.length > 0;
    node.style = {
      ...baseDefaults,
      ...resolvedStyle,
      ...(showingPlaceholder && props.placeholderTextColor
        ? { color: props.placeholderTextColor }
        : {}),
      ...(secureRedacted ? { color: 'transparent' } : {}),
      ...(showingPlaceholder
        ? ({
            __preferPlaceholder: true,
            __placeholderColor: props.placeholderTextColor ?? '#8E8E93',
          } as Record<string, unknown>)
        : {}),
    };
  } else {
    node.style = resolvedStyle;
  }
  commitNodeStyle(node, node.style);
  syncScrollContentContainer(node, props);

  if (reanimatedHandles.length > 0) {
    const syncAnimatedStyle = () => {
      const nextResolved = resolveStyleProp(rawStyleProp);
      commitNodeStyle(node, {
        ...(hiddenStyleMap.get(node) ?? node.style),
        translateX: nextResolved.translateX,
        translateY: nextResolved.translateY,
        scale: nextResolved.scale,
        scaleX: nextResolved.scaleX,
        scaleY: nextResolved.scaleY,
        rotate: nextResolved.rotate,
        ...nextResolved,
      });
    };
    const unsubs = reanimatedHandles.map((h) => h.subscribe(syncAnimatedStyle));
    reanimatedStyleUnsubs.set(node, unsubs);
  }

  // Text content & accessibility defaults
  explicitA11yLabelMap.set(node, props.accessibilityLabel !== undefined);

  if (sceneType === 'Text') {
    node.accessibilityRole = props.accessibilityRole ?? 'text';
    if (isDirectTextChild(rawType, props)) {
      const textVal = String(props.children);
      node.text = textVal;
      node.accessibilityLabel = props.accessibilityLabel ?? textVal;
    } else if (typeof props.text === 'string') {
      node.text = props.text;
      node.accessibilityLabel = props.accessibilityLabel ?? props.text;
    } else if (node.children.length > 0) {
      const combined = collectTextContent(node);
      node.text = combined;
      node.accessibilityLabel = props.accessibilityLabel ?? combined;
    } else {
      node.text = '';
      node.accessibilityLabel = props.accessibilityLabel ?? '';
    }
  } else if (sceneType === 'Button') {
    node.accessibilityRole = props.accessibilityRole ?? 'button';
    delete node.accessibilityLabel;
    if (props.accessibilityLabel !== undefined) {
      node.accessibilityLabel = props.accessibilityLabel;
    } else {
      // An accessible RCTView without a label reads its descendants' labels
      // (RCTRecursiveAccessibilityLabel), so a pressable is named by the text inside it.
      Object.defineProperty(node, 'accessibilityLabel', {
        get: () => recursiveAccessibilityLabel(node),
        enumerable: true,
        configurable: true,
      });
    }
    node.text = props.text ?? props.title;
  } else if (sceneType === 'TextInput') {
    const rawVal = props.value ?? props.defaultValue ?? props.text ?? '';
    const valueStr = rawVal === '' ? '' : String(rawVal);
    node.text = valueStr;
    node.placeholder = props.placeholder ?? '';
    node.accessibilityRole = props.accessibilityRole ?? 'textbox';
    node.accessibilityLabel = props.accessibilityLabel ?? props.placeholder ?? valueStr;
  } else if (sceneType === 'ScrollView') {
    node.accessibilityRole = props.accessibilityRole ?? 'scrollview';
    node.accessibilityLabel = props.accessibilityLabel;
    node.text = props.text;
  } else if (sceneType === 'Image') {
    node.accessibilityRole = props.accessibilityRole ?? 'image';
    node.accessibilityLabel = props.accessibilityLabel;
    node.text = props.text;
  } else {
    node.accessibilityRole = props.accessibilityRole;
    node.accessibilityLabel = props.accessibilityLabel;
    node.text = props.text;
  }
}

export function resolveContainerSceneTree(
  container: OpenPeachContainer
): SceneNode | null {
  if (container.unmounted || container.children.length === 0) {
    return null;
  }
  if (container.children.length === 1) {
    return container.children[0];
  }
  return {
    type: 'View',
    style: { flexDirection: 'column' },
    children: [...container.children],
  };
}

// ============================================================================
// React Reconciler HostConfig (Mutation Mode — React 19 / reconciler 0.34)
// ============================================================================

const HostTransitionContext = createContext<null>(null);

const hostConfig: ReactReconciler.HostConfig<
  OpenPeachHostType,
  OpenPeachHostProps,
  OpenPeachContainer,
  SceneNode,
  SceneNode,
  SceneNode,
  SceneNode,
  never,
  never,
  SceneNode,
  OpenPeachHostContext,
  never,
  ReturnType<typeof setTimeout>,
  number,
  null,
  null,
  null,
  never,
  never,
  never
> = {
  // Modes
  supportsMutation: true,
  supportsPersistence: false,
  supportsHydration: false,
  supportsMicrotasks: true,
  isPrimaryRenderer: true,
  warnsIfNotActing: false,

  // Renderer metadata
  rendererVersion: '0.1.0',
  rendererPackageName: '@openpeach/react-native',
  extraDevToolsConfig: null,

  bindToConsole(methodName: string, args: any[], _badgeName: string) {
    const fn = (console as unknown as Record<string, (...a: any[]) => void>)[methodName];
    return () => {
      if (typeof fn === 'function') {
        fn.apply(console, args);
      }
    };
  },

  // Scheduling & timeouts
  scheduleTimeout: setTimeout,
  cancelTimeout: clearTimeout,
  noTimeout: -1,
  scheduleMicrotask: queueMicrotask,

  // Priorities & transitions (React 19)
  NotPendingTransition: null,
  HostTransitionContext,
  setCurrentUpdatePriority(newPriority: number) {
    currentUpdatePriority = newPriority;
  },
  getCurrentUpdatePriority() {
    if (forceSyncPriority) {
      return DiscreteEventPriority;
    }
    return currentUpdatePriority;
  },
  resolveUpdatePriority() {
    if (forceSyncPriority) {
      return DiscreteEventPriority;
    }
    if (currentUpdatePriority !== NoEventPriority) {
      return currentUpdatePriority;
    }
    return DefaultEventPriority;
  },
  resetFormInstance() {},
  requestPostPaintCallback(callback: (time: number) => void) {
    queueMicrotask(() => callback(performance.now()));
  },
  shouldAttemptEagerTransition() {
    return false;
  },
  trackSchedulerEvent() {},
  resolveEventType() {
    return null;
  },
  resolveEventTimeStamp() {
    return -1.1;
  },

  // Suspense commit hooks
  maySuspendCommit() {
    return false;
  },
  maySuspendCommitOnUpdate() {
    return false;
  },
  maySuspendCommitInSyncRender() {
    return false;
  },
  preloadInstance() {
    return true;
  },
  startSuspendingCommit() {
    return null;
  },
  suspendInstance() {},
  suspendOnActiveViewTransition() {},
  waitForCommitToBeReady() {
    return null;
  },
  getSuspendedCommitReason() {
    return null;
  },

  // Host Context
  getRootHostContext() {
    return ROOT_HOST_CONTEXT;
  },
  getChildHostContext(parentHostContext, type) {
    if (normalizeSceneType(type) === 'Text') {
      return TEXT_HOST_CONTEXT;
    }
    return parentHostContext;
  },
  getPublicInstance(instance) {
    return instance;
  },

  // Commit lifecycle
  prepareForCommit() {
    return null;
  },
  resetAfterCommit(container) {
    container.commitVersion += 1;
    if (!container.unmounted && container.onCommit) {
      container.onCommit(resolveContainerSceneTree(container), container);
    }
    if (!container.unmounted && container.commitListeners.size > 0) {
      const scene = resolveContainerSceneTree(container);
      for (const listener of [...container.commitListeners]) listener(scene);
    }
  },
  preparePortalMount() {},

  // Instance creation
  createInstance(type, props, rootContainer, _hostContext, internalHandle) {
    const node: SceneNode = {
      type: normalizeSceneType(type),
      style: {},
      children: [],
    };
    if (type === 'SafeAreaView') {
      instanceSafeAreaMap.set(node, rootContainer.safeArea);
    }
    applyPropsToSceneNode(node, type, props, extractFiberKey(internalHandle));
    return node;
  },

  createTextInstance(text) {
    const node: SceneNode = {
      type: 'Text',
      text,
      accessibilityRole: 'text',
      accessibilityLabel: text,
      style: {
        fontSize: 14,
        color: '#000000',
      },
      children: [],
    };
    explicitA11yLabelMap.set(node, false);
    return node;
  },

  shouldSetTextContent(type, props) {
    return isDirectTextChild(type, props);
  },

  appendInitialChild(parentInstance, child) {
    appendChildToList(hostChildList(parentInstance), child);
    parentMap.set(child, parentInstance);
    if (parentInstance.type === 'Text') {
      syncTextAncestors(parentInstance);
    }
  },

  finalizeInitialChildren() {
    return false;
  },

  // Mutation methods
  appendChild(parentInstance, child) {
    appendChildToList(hostChildList(parentInstance), child);
    parentMap.set(child, parentInstance);
    if (parentInstance.type === 'Text') {
      syncTextAncestors(parentInstance);
    }
  },

  appendChildToContainer(container, child) {
    if (container.unmounted) return;
    appendChildToList(container.children, child);
    parentMap.delete(child);
  },

  insertBefore(parentInstance, child, beforeChild) {
    insertChildBeforeInList(hostChildList(parentInstance), child, beforeChild);
    parentMap.set(child, parentInstance);
    if (parentInstance.type === 'Text') {
      syncTextAncestors(parentInstance);
    }
  },

  insertInContainerBefore(container, child, beforeChild) {
    if (container.unmounted) return;
    insertChildBeforeInList(container.children, child, beforeChild);
    parentMap.delete(child);
  },

  removeChild(parentInstance, child) {
    removeChildFromList(hostChildList(parentInstance), child);
    parentMap.delete(child);
    if (parentInstance.type === 'Text') {
      syncTextAncestors(parentInstance);
    }
  },

  removeChildFromContainer(container, child) {
    if (container.unmounted) return;
    removeChildFromList(container.children, child);
    parentMap.delete(child);
  },

  resetTextContent(instance) {
    instance.text = '';
    if (!explicitA11yLabelMap.get(instance)) {
      instance.accessibilityLabel = '';
    }
    syncTextAncestors(parentMap.get(instance));
  },

  commitTextUpdate(textInstance, _oldText, newText) {
    textInstance.text = newText;
    if (!explicitA11yLabelMap.get(textInstance)) {
      textInstance.accessibilityLabel = newText;
    }
    syncTextAncestors(parentMap.get(textInstance));
  },

  commitUpdate(instance, type, _prevProps, nextProps, internalHandle) {
    applyPropsToSceneNode(instance, type, nextProps, extractFiberKey(internalHandle));
    if (instance.type === 'Text') {
      syncTextAncestors(parentMap.get(instance));
    }
  },

  commitMount() {},

  // Suspense hides instances like RN `display: 'none'`: no layout space, no hit-testing.
  hideInstance(instance) {
    hideNode(instance);
  },

  hideTextInstance(textInstance) {
    textInstance.text = '';
    hideNode(textInstance);
    syncTextAncestors(parentMap.get(textInstance));
  },

  unhideInstance(instance) {
    unhideNode(instance);
  },

  unhideTextInstance(textInstance, text) {
    unhideNode(textInstance);
    textInstance.text = text;
    if (!explicitA11yLabelMap.get(textInstance)) {
      textInstance.accessibilityLabel = text;
    }
    syncTextAncestors(parentMap.get(textInstance));
  },

  clearContainer(container) {
    if (container.unmounted) return;
    for (const child of container.children) {
      parentMap.delete(child);
      childListMap.delete(child);
    }
    container.children.length = 0;
  },

  // Scope & deletion hooks
  getInstanceFromNode() {
    return null;
  },
  beforeActiveInstanceBlur() {},
  afterActiveInstanceBlur() {},
  prepareScopeUpdate() {},
  getInstanceFromScope() {
    return null;
  },
  detachDeletedInstance(node) {
    clearReanimatedSubscriptions(node);
    parentMap.delete(node);
    childListMap.delete(node);
    hiddenStyleMap.delete(node);
    scrollContentMap.delete(node);
    instanceSafeAreaMap.delete(node);
    explicitA11yLabelMap.delete(node);
  },
};

export const openPeachReconciler = ReactReconciler(hostConfig);

// ============================================================================
// Public Root, Synchronous Flush, and One-Shot Render APIs
// ============================================================================

/**
 * Deterministically flush synchronous React state updates AND passive effects
 * (`useEffect` mounts, updates, and cleanups).
 */
export function flushSync<R>(fn?: () => R): R {
  const prevPriority = currentUpdatePriority;
  const prevForceSync = forceSyncPriority;
  currentUpdatePriority = DiscreteEventPriority;
  forceSyncPriority = true;
  try {
    const result = fn
      ? openPeachReconciler.flushSyncFromReconciler(fn)
      : (openPeachReconciler.flushSyncFromReconciler() as unknown as R);
    openPeachReconciler.flushSyncWork();
    // Drain any passive effects and any state updates they schedule synchronously
    let guard = 0;
    while (guard < 50) {
      const didFlush = openPeachReconciler.flushSyncFromReconciler(() =>
        openPeachReconciler.flushPassiveEffects()
      );
      openPeachReconciler.flushSyncWork();
      if (!didFlush) break;
      guard += 1;
    }
    return result;
  } finally {
    forceSyncPriority = prevForceSync;
    currentUpdatePriority = prevPriority;
  }
}

// Animated re-renders the components one frame touches; commit them together, like a native frame.
setAnimationFrameBatcher((run) => flushSync(run));

function describeInvalidRootElement(element: unknown): string {
  if (typeof element === 'function') {
    return `function ${element.name || '(anonymous)'} — wrap with React.createElement(...)`;
  }
  if (typeof element === 'symbol') {
    return `symbol ${String(element)}`;
  }
  if (typeof element === 'object' && element !== null) {
    const keys = Object.keys(element as Record<string, unknown>).slice(0, 6).join(', ');
    return `plain object {${keys}}`;
  }
  return typeof element;
}

function validateRootElement(element: unknown): void {
  if (
    element === null ||
    element === undefined ||
    typeof element === 'boolean' ||
    typeof element === 'string' ||
    typeof element === 'number' ||
    typeof element === 'bigint'
  ) {
    return;
  }
  if (isValidElement(element)) {
    return;
  }
  if (Array.isArray(element)) {
    for (const item of element) {
      validateRootElement(item);
    }
    return;
  }
  throw new TypeError(
    `OpenPeach renderRoot: invalid root element (${describeInvalidRootElement(element)}). Expected a React element, string, number, boolean, null, or array of React nodes.`
  );
}

/**
 * Create a lifecycle-managed OpenPeach React Fiber root that commits directly
 * into OpenPeach Scene IR (`SceneNode`).
 */
export function createOpenPeachRoot(
  options: CreateOpenPeachRootOptions = {}
): OpenPeachRoot {
  if (options.window) setWindowDimensions(options.window);
  const container: OpenPeachContainer = {
    children: [],
    unmounted: false,
    commitVersion: 0,
    errors: [],
    safeArea: options.safeArea ?? DEFAULT_SAFE_AREA_INSETS,
    onCommit: options.onCommit,
    commitListeners: new Set(),
  };

  const onUncaughtError = (
    error: unknown,
    errorInfo: { componentStack?: string | null }
  ) => {
    container.errors.push({
      kind: 'uncaught',
      error,
      componentStack: errorInfo?.componentStack,
    });
    if (options.onUncaughtError) {
      options.onUncaughtError(error, errorInfo);
    }
  };

  const onCaughtError = (
    error: unknown,
    errorInfo: { componentStack?: string | null; errorBoundary?: unknown }
  ) => {
    container.errors.push({
      kind: 'caught',
      error,
      componentStack: errorInfo?.componentStack,
    });
    if (options.onCaughtError) {
      options.onCaughtError(error, errorInfo);
    }
  };

  const onRecoverableError = (
    error: unknown,
    errorInfo: { componentStack?: string | null }
  ) => {
    container.errors.push({
      kind: 'recoverable',
      error,
      componentStack: errorInfo?.componentStack,
    });
    if (options.onRecoverableError) {
      options.onRecoverableError(error, errorInfo);
    }
  };

  const fiberRoot = openPeachReconciler.createContainer(
    container,
    ConcurrentRoot,
    null,
    Boolean(options.strictMode),
    null,
    options.identifierPrefix ?? 'op',
    onUncaughtError,
    onCaughtError,
    onRecoverableError,
    () => {},
    null
  );

  const root: OpenPeachRoot = {
    container,

    render(element: ReactNode): SceneNode | null {
      if (container.unmounted) {
        throw new Error('Cannot render into an unmounted OpenPeach root');
      }
      validateRootElement(element);
      flushSync(() => {
        openPeachReconciler.updateContainerSync(
          createElement(SafeAreaInsetsContext.Provider, { value: container.safeArea }, element),
          fiberRoot,
          null,
          null
        );
      });
      return resolveContainerSceneTree(container);
    },

    unmount(): void {
      if (container.unmounted) {
        return;
      }
      // Suppress onCommit notifications during/after teardown while letting
      // React cleanly unmount fibers and execute all useEffect cleanups.
      const savedOnCommit = container.onCommit;
      container.onCommit = undefined;
      try {
        flushSync(() => {
          openPeachReconciler.updateContainerSync(null, fiberRoot, null, null);
        });
      } finally {
        container.unmounted = true;
        container.children.length = 0;
        container.onCommit = savedOnCommit;
      }
    },

    getSceneTree(): SceneNode | null {
      return resolveContainerSceneTree(container);
    },

    getChildren(): SceneNode[] {
      return [...container.children];
    },

    isUnmounted(): boolean {
      return container.unmounted;
    },

    getErrors(): readonly OpenPeachErrorRecord[] {
      return container.errors;
    },

    flushSync<R>(fn: () => R): R {
      return flushSync(fn);
    },

    waitForScene(predicate, { timeoutMs }): Promise<SceneNode> {
      const current = resolveContainerSceneTree(container);
      if (current && predicate(current)) return Promise.resolve(current);
      return new Promise((resolve, reject) => {
        const settle = () => {
          clearTimeout(timer);
          container.commitListeners.delete(listener);
        };
        const listener = (scene: SceneNode | null) => {
          if (scene && predicate(scene)) {
            settle();
            resolve(scene);
          }
        };
        const timer = setTimeout(() => {
          settle();
          reject(new Error(`waitForScene: no commit matched within ${timeoutMs} ms`));
        }, timeoutMs);
        container.commitListeners.add(listener);
      });
    },
  };

  return root;
}

/**
 * Mounts a React element into a new lifecycle-managed OpenPeach Fiber root,
 * flushing initial render + passive effects synchronously, and returns the root.
 */
export function renderRoot(
  element: ReactNode,
  options?: CreateOpenPeachRootOptions
): OpenPeachRoot {
  validateRootElement(element);
  const root = createOpenPeachRoot(options);
  root.render(element);
  return root;
}

/**
 * Convenience one-shot helper: renders a React element synchronously into an
 * OpenPeach Scene IR `SceneNode` tree and returns the resulting tree.
 */
export function renderToSceneTree(
  element: ReactNode,
  options?: CreateOpenPeachRootOptions
): SceneNode | null {
  const root = createOpenPeachRoot(options);
  return root.render(element);
}
