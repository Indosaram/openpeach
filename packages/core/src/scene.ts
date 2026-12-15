/**
 * OpenPeach Core — Clean-room Scene Graph, Flexbox Layout Engine,
 * Liquid Glass Descriptors, Damage Rect Tracking, Model/Presentation Layer Separation,
 * Spring Physics & Presentation-Layer Hit Testing.
 */

import { DEFAULT_SPRING, nativeStepSpring, type SpringConfig, type SpringState } from './ffi.ts';

export { DEFAULT_SPRING };
export type { SpringConfig, SpringState };

export type GlassMaterial =
  | 'ultraThin'
  | 'thin'
  | 'regular'
  | 'thick'
  | 'chrome'
  | 'clear'
  | (string & {});

export interface GlassEffectDescriptor {
  material: GlassMaterial;
  blurRadius: number;
  tintColor: string;
  refraction: number;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PresentationTransform {
  translateX: number;
  translateY: number;
  scale: number;
  opacity: number;
}

export interface LinearGradientStyle {
  colors: string[];
  stops?: number[];
  start?: [number, number];
  end?: [number, number];
}

export interface NodeStyle {
  flex?: number;
  flexDirection?: 'row' | 'column';
  alignItems?: 'flex-start' | 'center' | 'flex-end' | 'stretch';
  alignSelf?: 'auto' | 'flex-start' | 'center' | 'flex-end' | 'stretch';
  justifyContent?: 'flex-start' | 'center' | 'flex-end' | 'space-between';
  gap?: number;
  padding?: number;
  paddingVertical?: number;
  paddingHorizontal?: number;
  paddingTop?: number;
  paddingBottom?: number;
  paddingLeft?: number;
  paddingRight?: number;
  width?: number;
  height?: number;
  backgroundColor?: string;
  linearGradient?: LinearGradientStyle;
  borderRadius?: number;
  borderColor?: string;
  borderWidth?: number;
  shadowColor?: string;
  shadowRadius?: number;
  shadowOffsetX?: number;
  shadowOffsetY?: number;
  color?: string;
  fontFamily?: string;
  fontSize?: number;
  fontWeight?: string | number;
  lineHeight?: number;
  textAlign?: 'left' | 'center' | 'right' | 'justify' | 'start' | 'end';
  maxLines?: number;
  ellipsis?: string;
  svgPath?: string;
  contentMode?: 'cover' | 'contain' | 'fill';
  overflow?: 'visible' | 'hidden' | 'scroll';
  translateX?: number;
  translateY?: number;
  scale?: number;
  opacity?: number;
  [key: string]: unknown;
}

export interface PressEvent {
  x: number;
  y: number;
  frameNumber: number;
}

export interface SceneNodeInput {
  type: string;
  testID?: string;
  text?: string;
  placeholder?: string;
  imagePath?: string;
  imageBase64?: string;
  imageBytes?: Uint8Array;
  contentMode?: 'cover' | 'contain' | 'fill';
  svgPath?: string;
  accessibilityRole?: string;
  accessibilityLabel?: string;
  scrollOffset?: number;
  style?: NodeStyle;
  spring?: boolean | Partial<SpringConfig>;
  glassEffect?: GlassEffectDescriptor;
  onPress?: (event?: PressEvent) => void;
  onChangeText?: (value: string) => void;
  onScroll?: (deltaY: number) => void;
  children?: SceneNodeInput[];
  [key: string]: unknown;
}

export interface LayoutNode extends Omit<SceneNodeInput, 'children'> {
  modelRect: Rect;
  presentationRect: Rect;
  presentationTransform: PresentationTransform;
  children: LayoutNode[];
}

export interface TextLineMetric {
  startIndex: number;
  endIndex: number;
  width: number;
  height: number;
  baseline: number;
  left: number;
  lineNumber: number;
}

export interface TextMetrics {
  width: number;
  height: number;
  lines: string[];
  lineMetrics?: TextLineMetric[];
}

export type TextMeasurer = (
  text: string | undefined | null,
  style: NodeStyle,
  maxWidth: number
) => TextMetrics | null;

export type DamageReason =
  | 'added'
  | 'removed'
  | 'moved'
  | 'resized'
  | 'transform'
  | 'text'
  | 'glass'
  | 'style';

export interface DamageRect extends Rect {
  nodeKey: string;
  reason: DamageReason;
}

export interface AccessibilityNode {
  type: string;
  testID: string | null;
  role: string;
  label: string | null;
  value?: string;
  bounds: Rect;
  glassEffect?: GlassEffectDescriptor;
  children: AccessibilityNode[];
}

/**
 * Steps a damped harmonic oscillator (Core Animation style spring) using the native C++ engine.
 */
export function stepSpring(
  state: SpringState,
  target: number,
  dtSec: number,
  config: Partial<SpringConfig> = DEFAULT_SPRING
): Required<SpringState> {
  return nativeStepSpring(state, target, dtSec, config);
}

let activeTextMeasurer: TextMeasurer | null = null;

/**
 * Installs an optional custom text measurer (e.g. real Skia ParagraphBuilder)
 * used by `measureText` and `computeLayout`. Pass `null` to restore the default heuristic.
 */
export function setTextMeasurer(measurer: TextMeasurer | null): void {
  activeTextMeasurer = measurer;
}

/**
 * Returns the currently installed custom text measurer, or `null` if using the default heuristic.
 */
export function getTextMeasurer(): TextMeasurer | null {
  return activeTextMeasurer;
}

/**
 * Estimates single-line or multi-line text metrics deterministically
 * (or delegates to the installed Skia text measurer when enabled).
 */
export function measureText(
  text: string | undefined | null,
  style: NodeStyle = {},
  maxWidth = Infinity
): TextMetrics {
  if (activeTextMeasurer) {
    const measured = activeTextMeasurer(text, style, maxWidth);
    if (measured) {
      return measured;
    }
  }

  const fontSize = style.fontSize ?? 16;
  const lineHeight = style.lineHeight ?? Math.round(fontSize * 1.35);
  const hasText = Boolean(text && text.length > 0);
  const content = hasText ? String(text) : 'I'; // Reserve line height even when empty
  const avgCharWidth = fontSize * 0.56;
  const rawWidth = content.length * avgCharWidth;

  if (!Number.isFinite(maxWidth) || maxWidth <= 0 || rawWidth <= maxWidth) {
    return {
      width: hasText ? Math.ceil(rawWidth + 0.001) : 0,
      height: lineHeight,
      lines: [text ?? ''],
    };
  }

  const charsPerLine = Math.max(1, Math.floor(maxWidth / avgCharWidth));
  const lines: string[] = [];
  for (let i = 0; i < content.length; i += charsPerLine) {
    lines.push(content.slice(i, i + charsPerLine));
  }
  return {
    width: Math.min(maxWidth, Math.ceil(charsPerLine * avgCharWidth + 0.001)),
    height: lines.length * lineHeight,
    lines,
  };
}

/**
 * Clean-room Flexbox-inspired layout engine for the Model Layer.
 * Computes exact { x, y, width, height } rects for every node in the tree.
 */
export function computeLayout(
  node: SceneNodeInput,
  available: Rect = { x: 0, y: 0, width: 393, height: 852 }
): LayoutNode {
  const style = node.style ?? {};
  const padTop = style.paddingTop ?? style.paddingVertical ?? style.padding ?? 0;
  const padBottom = style.paddingBottom ?? style.paddingVertical ?? style.padding ?? 0;
  const padLeft = style.paddingLeft ?? style.paddingHorizontal ?? style.padding ?? 0;
  const padRight = style.paddingRight ?? style.paddingHorizontal ?? style.padding ?? 0;

  let width = style.width ?? available.width;
  let height: number | null = style.height ?? null;

  if (node.type === 'Text' || node.type === 'TextInput') {
    const innerMax = Math.max(0, width - padLeft - padRight);
    const metrics = measureText(node.text ?? node.placeholder ?? '', style, innerMax);
    if (style.width == null && style.alignSelf !== 'stretch' && style.flex == null) {
      width = Math.min(available.width, metrics.width + padLeft + padRight);
    }
    if (height == null) {
      height = metrics.height + padTop + padBottom;
    }
  }

  const direction = style.flexDirection ?? 'column';
  const gap = style.gap ?? 0;
  const children = node.children ?? [];

  const innerX = available.x + padLeft;
  const innerY = available.y + padTop;
  const innerWidth = Math.max(0, width - padLeft - padRight);
  const innerHeight =
    height != null
      ? Math.max(0, height - padTop - padBottom)
      : Math.max(0, available.height - padTop - padBottom);

  const laidOutChildren: LayoutNode[] = [];

  if (direction === 'row') {
    const totalGap = gap * Math.max(0, children.length - 1);
    const flexChildren = children.filter((c) => (c.style?.flex ?? 0) > 0);
    const totalFlex = flexChildren.reduce((sum, c) => sum + (c.style?.flex ?? 0), 0);

    let fixedWidth = 0;
    const preMeasured = children.map((child) => {
      if ((child.style?.flex ?? 0) > 0) return null;
      const measured = computeLayout(child, {
        x: 0,
        y: 0,
        width: child.style?.width ?? innerWidth,
        height: child.style?.height ?? innerHeight,
      });
      fixedWidth += measured.modelRect.width;
      return measured;
    });

    const remainingWidth = Math.max(0, innerWidth - fixedWidth - totalGap);
    let cursorX = innerX;
    let maxChildHeight = 0;

    children.forEach((child, idx) => {
      const flex = child.style?.flex ?? 0;
      const childW =
        flex > 0
          ? (remainingWidth * flex) / totalFlex
          : preMeasured[idx]!.modelRect.width;
      const laid = computeLayout(child, {
        x: cursorX,
        y: innerY,
        width: childW,
        height: child.style?.height ?? innerHeight,
      });
      laidOutChildren.push(laid);
      cursorX += laid.modelRect.width + gap;
      maxChildHeight = Math.max(maxChildHeight, laid.modelRect.height);
    });

    if (height == null) {
      height = maxChildHeight + padTop + padBottom;
    }
  } else {
    const totalGap = gap * Math.max(0, children.length - 1);
    const flexChildren = children.filter((c) => (c.style?.flex ?? 0) > 0);
    const totalFlex = flexChildren.reduce((sum, c) => sum + (c.style?.flex ?? 0), 0);

    let fixedHeight = 0;
    const preMeasured = children.map((child) => {
      if ((child.style?.flex ?? 0) > 0) return null;
      const measured = computeLayout(child, {
        x: innerX,
        y: 0,
        width: child.style?.width ?? innerWidth,
        height: child.style?.height ?? innerHeight,
      });
      fixedHeight += measured.modelRect.height;
      return measured;
    });

    const remainingHeight = Math.max(0, innerHeight - fixedHeight - totalGap);
    let cursorY = innerY - (node.scrollOffset ?? 0);

    children.forEach((child, idx) => {
      const flex = child.style?.flex ?? 0;
      const childH =
        flex > 0
          ? (remainingHeight * flex) / totalFlex
          : preMeasured[idx]!.modelRect.height;
      const childW = child.style?.width ?? innerWidth;
      let childX = innerX;
      if (style.alignItems === 'center') {
        childX = innerX + (innerWidth - childW) / 2;
      } else if (style.alignItems === 'flex-end') {
        childX = innerX + (innerWidth - childW);
      }

      const laid = computeLayout(child, {
        x: childX,
        y: cursorY,
        width: childW,
        height: childH,
      });
      laidOutChildren.push(laid);
      cursorY += laid.modelRect.height + gap;
    });

    if (height == null) {
      const contentH =
        laidOutChildren.reduce((s, c) => s + c.modelRect.height, 0) + totalGap;
      height = contentH + padTop + padBottom;
    }
  }

  const modelRect: Rect = {
    x: Math.round(available.x * 100) / 100,
    y: Math.round(available.y * 100) / 100,
    width: Math.round(width * 100) / 100,
    height: Math.round((height ?? 0) * 100) / 100,
  };

  return {
    ...node,
    glassEffect: node.glassEffect ? { ...node.glassEffect } : undefined,
    modelRect,
    presentationRect: { ...modelRect },
    presentationTransform: {
      translateX: style.translateX ?? 0,
      translateY: style.translateY ?? 0,
      scale: style.scale ?? 1,
      opacity: style.opacity ?? 1,
    },
    children: laidOutChildren,
  };
}

/**
 * Computes the screen-space visual bounding rect of a node in the Presentation Layer.
 */
export function getVisualRect(node: LayoutNode): Rect {
  const rect = node.presentationRect ?? node.modelRect;
  const tx = node.presentationTransform?.translateX ?? 0;
  const ty = node.presentationTransform?.translateY ?? 0;
  const scale = node.presentationTransform?.scale ?? 1;

  const cx = rect.x + rect.width / 2 + tx;
  const cy = rect.y + rect.height / 2 + ty;
  const w = rect.width * scale;
  const h = rect.height * scale;

  return {
    x: Math.round((cx - w / 2) * 100) / 100,
    y: Math.round((cy - h / 2) * 100) / 100,
    width: Math.round(w * 100) / 100,
    height: Math.round(h * 100) / 100,
  };
}

function unionRect(a: Rect, b: Rect): Rect {
  const minX = Math.min(a.x, b.x);
  const minY = Math.min(a.y, b.y);
  const maxX = Math.max(a.x + a.width, b.x + b.width);
  const maxY = Math.max(a.y + a.height, b.y + b.height);
  return {
    x: Math.round(minX * 100) / 100,
    y: Math.round(minY * 100) / 100,
    width: Math.round((maxX - minX) * 100) / 100,
    height: Math.round((maxY - minY) * 100) / 100,
  };
}

function flattenSceneByKey(
  node: LayoutNode | null,
  path = 'root',
  out: Map<string, LayoutNode> = new Map()
): Map<string, LayoutNode> {
  if (!node) return out;
  const key = node.testID ? `id:${node.testID}` : path;
  out.set(key, node);
  for (let i = 0; i < node.children.length; i++) {
    flattenSceneByKey(node.children[i]!, `${path}.${i}`, out);
  }
  return out;
}

function glassEffectsEqual(
  a: GlassEffectDescriptor | undefined,
  b: GlassEffectDescriptor | undefined
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.material === b.material &&
    a.blurRadius === b.blurRadius &&
    a.tintColor === b.tintColor &&
    a.refraction === b.refraction
  );
}

const VISUAL_STYLE_KEYS = [
  'backgroundColor',
  'color',
  'borderRadius',
  'borderColor',
  'borderWidth',
  'fontSize',
  'fontWeight',
] as const;

function visualStylesEqual(a?: NodeStyle, b?: NodeStyle): boolean {
  for (const key of VISUAL_STYLE_KEYS) {
    if (a?.[key] !== b?.[key]) return false;
  }
  return true;
}

/**
 * Computes minimal compositor damage rectangles between `prevScene` and `nextScene`.
 * Used by the compositor to repaint only dirty regions between frames.
 */
export function computeDamageRects(
  prevScene: LayoutNode | null,
  nextScene: LayoutNode | null
): DamageRect[] {
  const damage: DamageRect[] = [];

  if (!prevScene && !nextScene) {
    return damage;
  }

  if (!prevScene && nextScene) {
    const rect = getVisualRect(nextScene);
    damage.push({ ...rect, nodeKey: nextScene.testID ? `id:${nextScene.testID}` : 'root', reason: 'added' });
    return damage;
  }

  if (prevScene && !nextScene) {
    const rect = getVisualRect(prevScene);
    damage.push({ ...rect, nodeKey: prevScene.testID ? `id:${prevScene.testID}` : 'root', reason: 'removed' });
    return damage;
  }

  const prevMap = flattenSceneByKey(prevScene);
  const nextMap = flattenSceneByKey(nextScene);

  for (const [key, nextNode] of nextMap) {
    const prevNode = prevMap.get(key);
    const nextVis = getVisualRect(nextNode);

    if (!prevNode) {
      damage.push({ ...nextVis, nodeKey: key, reason: 'added' });
      continue;
    }

    const prevVis = getVisualRect(prevNode);
    const prevRect = prevNode.presentationRect;
    const nextRect = nextNode.presentationRect;

    if (prevRect.width !== nextRect.width || prevRect.height !== nextRect.height) {
      damage.push({ ...unionRect(prevVis, nextVis), nodeKey: key, reason: 'resized' });
      continue;
    }

    if (prevRect.x !== nextRect.x || prevRect.y !== nextRect.y) {
      damage.push({ ...unionRect(prevVis, nextVis), nodeKey: key, reason: 'moved' });
      continue;
    }

    const pt = prevNode.presentationTransform;
    const nt = nextNode.presentationTransform;
    if (
      pt.translateX !== nt.translateX ||
      pt.translateY !== nt.translateY ||
      pt.scale !== nt.scale ||
      pt.opacity !== nt.opacity
    ) {
      damage.push({ ...unionRect(prevVis, nextVis), nodeKey: key, reason: 'transform' });
      continue;
    }

    if ((prevNode.text ?? null) !== (nextNode.text ?? null)) {
      damage.push({ ...nextVis, nodeKey: key, reason: 'text' });
      continue;
    }

    if (!glassEffectsEqual(prevNode.glassEffect, nextNode.glassEffect)) {
      damage.push({ ...nextVis, nodeKey: key, reason: 'glass' });
      continue;
    }

    if (!visualStylesEqual(prevNode.style, nextNode.style)) {
      damage.push({ ...nextVis, nodeKey: key, reason: 'style' });
    }
  }

  for (const [key, prevNode] of prevMap) {
    if (!nextMap.has(key)) {
      const prevVis = getVisualRect(prevNode);
      damage.push({ ...prevVis, nodeKey: key, reason: 'removed' });
    }
  }

  return damage;
}

/**
 * Hit-tests the Presentation Layer (matching visual position during animations).
 * Returns the deepest interactive node (or deepest node) under (x, y).
 */
export function hitTest(
  node: LayoutNode | null,
  x: number,
  y: number,
  interactiveOnly = true
): LayoutNode | null {
  if (!node || (node.presentationTransform?.opacity ?? 1) <= 0.01) {
    return null;
  }

  const vis = getVisualRect(node);
  const inside =
    x >= vis.x &&
    x <= vis.x + vis.width &&
    y >= vis.y &&
    y <= vis.y + vis.height;

  if (!inside && node.style?.overflow === 'hidden') {
    return null;
  }

  // Traverse in reverse paint order (top-most child first)
  const children = node.children ?? [];
  for (let i = children.length - 1; i >= 0; i--) {
    const hit = hitTest(children[i]!, x, y, interactiveOnly);
    if (hit) return hit;
  }

  if (!inside) return null;
  if (!interactiveOnly) return node;

  const isInteractive =
    typeof node.onPress === 'function' ||
    typeof node.onChangeText === 'function' ||
    node.type === 'Button' ||
    node.type === 'TextInput' ||
    node.type === 'ScrollView';

  return isInteractive ? node : null;
}

/**
 * Finds a node by testID in the scene tree.
 */
export function findByTestId(node: LayoutNode | null, testId: string): LayoutNode | null {
  if (!node) return null;
  if (node.testID === testId) return node;
  for (const child of node.children ?? []) {
    const found = findByTestId(child, testId);
    if (found) return found;
  }
  return null;
}

/**
 * Extracts a clean Accessibility Tree for automated QA and UI inspection.
 */
export function buildAccessibilityTree(node: LayoutNode | null): AccessibilityNode | null {
  if (!node) return null;
  const vis = getVisualRect(node);

  return {
    type: node.type,
    testID: node.testID ?? null,
    role: node.accessibilityRole ?? inferRole(node.type),
    label: node.accessibilityLabel ?? node.text ?? node.placeholder ?? null,
    value: node.type === 'TextInput' ? (node.text ?? '') : undefined,
    bounds: {
      x: Math.round(vis.x),
      y: Math.round(vis.y),
      width: Math.round(vis.width),
      height: Math.round(vis.height),
    },
    ...(node.glassEffect ? { glassEffect: { ...node.glassEffect } } : {}),
    children: (node.children ?? [])
      .map(buildAccessibilityTree)
      .filter((child): child is AccessibilityNode => child !== null),
  };
}

function inferRole(type: string): string {
  switch (type) {
    case 'Button':
      return 'button';
    case 'Text':
      return 'text';
    case 'TextInput':
      return 'textbox';
    case 'ScrollView':
      return 'scrollview';
    default:
      return 'container';
  }
}
