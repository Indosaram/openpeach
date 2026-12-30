/**
 * OpenPeach Core — Clean-room Scene Graph, Flexbox Layout Engine,
 * Liquid Glass Descriptors, Damage Rect Tracking, Model/Presentation Layer Separation,
 * Spring Physics & Presentation-Layer Hit Testing.
 */

import { DEFAULT_SPRING, nativeStepSpring, type SpringConfig, type SpringState } from './ffi.ts';
import { resolveDevicePreset } from './device-presets.ts';
import type { CommitSemantics } from './scene-commit-format.ts';
import {
  clampDynamicTypeScale,
  normalizeThemeEnvironment,
  resolveSemanticColor,
  scaleFontSize,
  type ThemeEnvironment,
} from './theme-tokens.ts';

export { DEFAULT_SPRING };
export type { SpringConfig, SpringState, ThemeEnvironment };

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
  scaleX: number;
  scaleY: number;
  rotate: number;
  anchorX: number;
  anchorY: number;
  opacity: number;
}

export type TimingEasing = 'linear' | 'easeIn' | 'easeOut' | 'easeInOut';

export interface TimingAnimationConfig {
  durationMs: number;
  easing?: TimingEasing;
  delayMs?: number;
}

export interface VectorViewBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface VectorGradientStop {
  offset: number;
  color: string;
}

export interface VectorLinearGradient {
  kind: 'linearGradient';
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  stops: VectorGradientStop[];
  units?: 'objectBoundingBox' | 'userSpaceOnUse';
}

export interface VectorRadialGradient {
  kind: 'radialGradient';
  cx: number;
  cy: number;
  r: number;
  fx?: number;
  fy?: number;
  stops: VectorGradientStop[];
  units?: 'objectBoundingBox' | 'userSpaceOnUse';
}

export type LinearGradient = VectorLinearGradient;
export type RadialGradient = VectorRadialGradient;

export interface VectorSolidPaint {
  kind: 'solid';
  color: string;
}

export type VectorPaint = string | VectorSolidPaint | VectorLinearGradient | VectorRadialGradient;
export type StrokeLineCap = 'butt' | 'round' | 'square';
export type StrokeLineJoin = 'miter' | 'round' | 'bevel';
export type VectorFillRule = 'nonzero' | 'evenodd';

export interface PaintStyle {
  fill?: VectorPaint;
  fillOpacity?: number;
  fillRule?: VectorFillRule;
  stroke?: VectorPaint;
  strokeOpacity?: number;
  strokeWidth?: number;
  strokeLineCap?: StrokeLineCap;
  strokeLineJoin?: StrokeLineJoin;
  strokeMiterLimit?: number;
  strokeDashArray?: number[];
  strokeDashOffset?: number;
  opacity?: number;
}

export interface VectorTransform {
  translateX?: number;
  translateY?: number;
  scale?: number;
  scaleX?: number;
  scaleY?: number;
  rotate?: number;
  anchorX?: number;
  anchorY?: number;
  matrix?: [number, number, number, number, number, number];
}

/** Skia's path verbs (CanvasKit `MOVE_VERB`..`CLOSE_VERB`), used in a path op's command list. */
export const VECTOR_PATH_VERB = { MOVE: 0, LINE: 1, QUAD: 2, CUBIC: 4, CLOSE: 5 } as const;

export interface VectorPathOp {
  type: 'path';
  /** SVG path data, or a flat list of `VECTOR_PATH_VERB`s each followed by its coordinates. */
  d: string | number[];
  fillRule?: VectorFillRule;
  trimStart?: number;
  trimEnd?: number;
  paint?: PaintStyle;
  transform?: VectorTransform;
  opacity?: number;
}

export interface VectorRectOp {
  type: 'rect';
  x: number;
  y: number;
  width: number;
  height: number;
  rx?: number;
  ry?: number;
  paint?: PaintStyle;
  transform?: VectorTransform;
  opacity?: number;
}

export interface VectorCircleOp {
  type: 'circle';
  cx: number;
  cy: number;
  r: number;
  paint?: PaintStyle;
  transform?: VectorTransform;
  opacity?: number;
}

export interface VectorEllipseOp {
  type: 'ellipse';
  cx: number;
  cy: number;
  rx: number;
  ry: number;
  paint?: PaintStyle;
  transform?: VectorTransform;
  opacity?: number;
}

export interface VectorLineOp {
  type: 'line';
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  paint?: PaintStyle;
  transform?: VectorTransform;
  opacity?: number;
}

export interface VectorPolylineOp {
  type: 'polyline';
  points: Array<[number, number]>;
  paint?: PaintStyle;
  transform?: VectorTransform;
  opacity?: number;
}

export interface VectorPolygonOp {
  type: 'polygon';
  points: Array<[number, number]>;
  fillRule?: VectorFillRule;
  paint?: PaintStyle;
  transform?: VectorTransform;
  opacity?: number;
}

export interface VectorTextOp {
  type: 'text';
  x: number;
  y: number;
  text: string;
  fontSize?: number;
  fontFamily?: string;
  fontWeight?: string | number;
  textAnchor?: 'start' | 'middle' | 'end';
  paint?: PaintStyle;
  transform?: VectorTransform;
  opacity?: number;
}

export interface VectorClipPathOp {
  type: 'clipPath';
  clipOps: VectorDrawOp[];
  children: VectorDrawOp[];
  clipRule?: VectorFillRule;
  inverse?: boolean;
  blendMode?: number;
  transform?: VectorTransform;
  opacity?: number;
}

export interface VectorGroupOp {
  type: 'group';
  transform?: VectorTransform;
  opacity?: number;
  blendMode?: number;
  paint?: PaintStyle;
  children: VectorDrawOp[];
}

export interface VectorImageOp {
  type: 'image';
  imageId: number;
  x: number;
  y: number;
  width: number;
  height: number;
  renderingMode?: number;
  tint?: string;
  blendMode?: number;
  transform?: VectorTransform;
  opacity?: number;
}

export type VectorDrawOp =
  | VectorPathOp
  | VectorRectOp
  | VectorCircleOp
  | VectorEllipseOp
  | VectorLineOp
  | VectorPolylineOp
  | VectorPolygonOp
  | VectorTextOp
  | VectorClipPathOp
  | VectorGroupOp
  | VectorImageOp;

export interface VectorDrawList {
  viewBox?: VectorViewBox;
  ops: VectorDrawOp[];
}

export interface KeyboardAvoidingConfig {
  behavior?: 'height' | 'position' | 'padding';
  enabled?: boolean;
  keyboardVerticalOffset?: number;
}

export interface SceneNodeProps {
  vectorDrawList?: VectorDrawList;
  svgPath?: string;
  sfSymbol?: string;
  systemImage?: string;
  keyboardAvoiding?: KeyboardAvoidingConfig;
  [key: string]: unknown;
}

export type GridAlignItems = 'start' | 'center' | 'end' | 'stretch' | 'flex-start' | 'flex-end';

export type GridTrackSpec =
  | { kind: 'px'; value: number }
  | { kind: 'percent'; value: number }
  | { kind: 'fr'; value: number }
  | { kind: 'auto' }
  | { kind: 'minmax'; min: { kind: 'px' | 'percent'; value: number }; max: { kind: 'px' | 'percent' | 'fr' | 'auto'; value: number } };

export interface LinearGradientStyle {
  colors: string[];
  stops?: number[];
  start?: [number, number];
  end?: [number, number];
}

export interface TextRunStyle {
  text: string;
  fontFamily?: string;
  fontSize?: number;
  fontWeight?: string | number;
  color?: string;
  letterSpacing?: number;
  fontTraits?: number;
  underlineStyle?: number;
  strikethroughStyle?: number;
  baselineOffset?: number;
}

export interface NodeStyle {
  display?: 'flex' | 'grid';
  position?: 'relative' | 'absolute';
  top?: number;
  left?: number;
  right?: number;
  bottom?: number;
  flex?: number;
  /** Yoga flexGrow (a zero flexBasis makes it `flex`; otherwise it grows from the content size). */
  flexGrow?: number;
  flexDirection?: 'row' | 'column';
  flexWrap?: 'nowrap' | 'wrap' | 'wrap-reverse';
  alignItems?: 'flex-start' | 'center' | 'flex-end' | 'stretch';
  alignSelf?: 'auto' | 'flex-start' | 'center' | 'flex-end' | 'stretch';
  justifyContent?:
    | 'flex-start'
    | 'center'
    | 'flex-end'
    | 'space-between'
    | 'space-around'
    | 'space-evenly';
  gap?: number;
  gridTemplateColumns?: string | number | Array<string | number>;
  gridTemplateRows?: string | number | Array<string | number>;
  gridColumnGap?: number;
  gridRowGap?: number;
  gridColumnSpan?: number;
  gridRowSpan?: number;
  gridAlignItems?: GridAlignItems;
  margin?: number;
  marginVertical?: number;
  marginHorizontal?: number;
  marginTop?: number;
  marginBottom?: number;
  marginLeft?: number;
  marginRight?: number;
  /** Yoga size bounds (max applies first, then min). */
  minWidth?: number;
  maxWidth?: number;
  minHeight?: number;
  maxHeight?: number;
  padding?: number;
  paddingVertical?: number;
  paddingHorizontal?: number;
  paddingTop?: number;
  paddingBottom?: number;
  paddingLeft?: number;
  paddingRight?: number;
  width?: number | string;
  height?: number | string;
  backgroundColor?: string;
  linearGradient?: LinearGradientStyle;
  borderRadius?: number;
  /** iOS continuous corners (CALayer `.continuous`, SwiftUI `.continuous`) or circular arcs. */
  cornerCurve?: 'continuous' | 'circular';
  /** CACornerMask bitmask: 1=topLeft, 2=topRight, 4=bottomLeft, 8=bottomRight (default all 4 = 15). */
  maskedCorners?: number;
  borderColor?: string;
  borderWidth?: number;
  /** When true, composites the border above contents and sublayers (CALayer behavior). */
  borderOverSublayers?: boolean;
  shadowColor?: string;
  shadowRadius?: number;
  shadowOffsetX?: number;
  shadowOffsetY?: number;
  /** SVG path data in local node coordinates for CALayer.shadowPath. */
  shadowPath?: string;
  color?: string;
  fontFamily?: string;
  fontSize?: number;
  fontWeight?: string | number;
  letterSpacing?: number;
  lineHeight?: number;
  lineSpacing?: number;
  textAlign?: 'left' | 'center' | 'right' | 'justify' | 'start' | 'end';
  maxLines?: number;
  ellipsis?: string;
  /** CoreText-style orphan-word wrapping strategy ('standard' avoids single-word last-line orphans). */
  lineBreakStrategy?: 'none' | 'standard';
  /** Per-run rich text styles preserved from multi-run CommitText / AttributedString. */
  textRuns?: TextRunStyle[];
  svgPath?: string;
  sfSymbol?: string;
  symbolRenderingMode?: 'monochrome' | 'hierarchical' | 'palette' | 'multicolor';
  foregroundPalette?: string[];
  /** Bitmask of OP_FONT_TRAIT_* flags (bit 1 = monospacedDigit / tabular numerals). */
  fontTraits?: number;
  contentMode?: 'cover' | 'contain' | 'fill';
  /** Non-scaling visual contents gravity (CALayer.contentsGravity). */
  contentsGravity?:
    | 'center'
    | 'top'
    | 'bottom'
    | 'left'
    | 'right'
    | 'topLeft'
    | 'topRight'
    | 'bottomLeft'
    | 'bottomRight';
  /** Intrinsic scale factor for unscaled contentsGravity placement (CALayer.contentsScale). */
  contentsScale?: number;
  /** Unit-coordinate sub-rectangle [x, y, width, height] of image contents (CALayer.contentsRect). */
  contentsRect?: [number, number, number, number];
  /** Template image tint color (UIImage.RenderingMode.alwaysTemplate). */
  contentsTintColor?: string;
  overflow?: 'visible' | 'hidden' | 'scroll';
  zIndex?: number;
  translateX?: number;
  translateY?: number;
  scale?: number;
  scaleX?: number;
  scaleY?: number;
  rotate?: number;
  anchorX?: number;
  anchorY?: number;
  /** Full 4x4 row-vector CATransform3D (16 elements) when not representable as skew-free 2D affine. */
  transform3d?: number[];
  /** Full 4x4 row-vector CATransform3D (16 elements) applied to sublayers about the anchor point. */
  sublayerTransform?: number[];
  /** When true, hides the layer and all its sublayers (CALayer.isHidden). */
  hidden?: boolean;
  /** When false, hides the layer when back-facing under a 3D transform (CALayer.isDoubleSided). */
  doubleSided?: boolean;
  /** Alpha mask layer whose alpha channel masks this layer and its sublayers (CALayer.mask). */
  mask?: SceneNodeInput;
  /** Backdrop blur sigma in points (Liquid Glass / Material). */
  backdropBlurSigma?: number;
  /** Translucent backdrop tint color string (Liquid Glass / Material). */
  backdropTint?: string;
  /** Liquid Glass specular sheen top opacity (0..1). */
  glassSpecularOpacity?: number;
  opacity?: number;
  [key: string]: unknown;
}

export interface PressEvent {
  x: number;
  y: number;
  frameNumber: number;
}

export interface VirtualizationMetadata {
  enabled: boolean;
  totalItems: number;
  renderedItems: number;
  startIndex: number;
  endIndex: number;
  overscan: number;
  viewportSize: number;
  totalContentSize: number;
  leadingSpacerSize: number;
  trailingSpacerSize: number;
}

export interface ScrollMetrics {
  contentWidth: number;
  contentHeight: number;
  viewportWidth: number;
  viewportHeight: number;
  maxScrollX: number;
  maxScrollY: number;
}

/**
 * Named node fields shared by scene input and laid-out nodes. Kept free of an index
 * signature: `Omit` over a type with `[key: string]` collapses every named member.
 */
interface SceneNodeFields {
  type: string;
  testID?: string;
  text?: string;
  placeholder?: string;
  imagePath?: string;
  imageBase64?: string;
  imageBytes?: Uint8Array;
  contentMode?: 'cover' | 'contain' | 'fill';
  svgPath?: string;
  sfSymbol?: string;
  systemImage?: string;
  vectorDrawList?: VectorDrawList;
  props?: SceneNodeProps;
  accessibilityRole?: string;
  accessibilityLabel?: string;
  semantics?: CommitSemantics;
  scrollOffset?: number;
  virtualization?: VirtualizationMetadata;
  trapsHitTest?: boolean;
  overlayRole?: 'backdrop' | 'modal' | 'sheet' | 'alert';
  style?: NodeStyle;
  spring?: boolean | Partial<SpringConfig>;
  timing?: boolean | Partial<TimingAnimationConfig>;
  glassEffect?: GlassEffectDescriptor;
  onPress?: (event?: PressEvent) => void;
  onLongPress?: (event?: any) => void;
  onPanStart?: (event: any) => void;
  onPanMove?: (event: any) => void;
  onPanEnd?: (event: any) => void;
  onSwipe?: (event: any) => void;
  onChangeText?: (value: string) => void;
  onSubmitEditing?: (value: string) => void;
  onFocus?: () => void;
  onBlur?: () => void;
  onScroll?: (deltaY: number) => void;
  editable?: boolean;
  focused?: boolean;
  selectionStart?: number;
  selectionEnd?: number;
  caretVisible?: boolean;
  composingText?: string;
  allowFontScaling?: boolean;
}

export interface SceneNodeInput extends SceneNodeFields {
  theme?: Partial<ThemeEnvironment>;
  children?: SceneNodeInput[];
  [key: string]: unknown;
}

export interface ComputeLayoutOptions {
  stretchCrossAxis?: boolean;
  theme?: Partial<ThemeEnvironment>;
  /**
   * Yoga's box model (React Native): `borderWidth` takes layout space inside the box, as padding
   * does. Off for SwiftUI, whose strokes draw over the content without moving it.
   */
  borderBox?: boolean;
  /** Active virtual keyboard frame in viewport coordinates, used by KeyboardAvoidingView nodes. */
  keyboardFrame?: Rect;
  /** Active virtual keyboard height in points (fallback if keyboardFrame is omitted). */
  keyboardHeight?: number;
}

export interface LayoutNode extends SceneNodeFields {
  modelRect: Rect;
  presentationRect: Rect;
  presentationTransform: PresentationTransform;
  scrollMetrics?: ScrollMetrics;
  theme?: ThemeEnvironment;
  children: LayoutNode[];
  [key: string]: unknown;
}

export type SceneNode = LayoutNode;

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
  | 'style'
  | 'focus';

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
  focused?: boolean;
  interactive?: boolean;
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
let textMeasurerVersion = 0;

const TEXT_MEASURE_CACHE_LIMIT = 16384;
const textMeasureCache = new Map<string, TextMetrics>();

/**
 * Installs an optional custom text measurer (e.g. real Skia ParagraphBuilder)
 * used by `measureText` and `computeLayout`. Pass `null` to restore the default heuristic.
 */
export function setTextMeasurer(measurer: TextMeasurer | null): void {
  activeTextMeasurer = measurer;
  textMeasurerVersion++;
  textMeasureCache.clear();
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
  maxWidth = Infinity,
  dynamicTypeScale?: number
): TextMetrics {
  const effectiveStyle: NodeStyle =
    dynamicTypeScale != null && style.__dynamicTypeScaled !== true
      ? {
          ...style,
          fontSize: scaleFontSize(style.fontSize ?? 16, dynamicTypeScale),
          ...(typeof style.lineHeight === 'number' && style.lineHeight > 0
            ? { lineHeight: scaleFontSize(style.lineHeight, dynamicTypeScale) }
            : {}),
          __dynamicTypeScaled: true,
        }
      : style;

  const fontSize = effectiveStyle.fontSize ?? 16;

  // Fast path: when using the default heuristic (no custom Skia measurer) and text fits on
  // a single line, compute directly without allocating a 12-part cache key string or Map entry.
  if (!activeTextMeasurer) {
    const hasText = Boolean(text && text.length > 0);
    const content = hasText ? String(text) : 'I';
    const avgCharWidth = fontSize * 0.56;
    const rawWidth = content.length * avgCharWidth;
    if (!Number.isFinite(maxWidth) || maxWidth <= 0 || rawWidth <= maxWidth) {
      const lineHeight = effectiveStyle.lineHeight ?? Math.round(fontSize * 1.35);
      return {
        width: hasText ? Math.ceil(rawWidth + 0.001) : 0,
        height: lineHeight,
        lines: [text ?? ''],
      };
    }
  }

  const maxWKey = Number.isFinite(maxWidth) ? maxWidth : 'Inf';
  const cacheKey = `${textMeasurerVersion}|${fontSize}|${effectiveStyle.lineHeight ?? ''}|${
    effectiveStyle.fontWeight ?? ''
  }|${effectiveStyle.fontFamily ?? ''}|${effectiveStyle.letterSpacing ?? ''}|${
    effectiveStyle.textAlign ?? ''
  }|${effectiveStyle.maxLines ?? ''}|${
    (effectiveStyle as Record<string, unknown>).numberOfLines ?? ''
  }|${effectiveStyle.ellipsis ?? ''}|${maxWKey}|${text ?? ''}`;

  const cached = textMeasureCache.get(cacheKey);
  if (cached) {
    // Promote hit to MRU so hot working sets do not thrash under eviction.
    textMeasureCache.delete(cacheKey);
    textMeasureCache.set(cacheKey, cached);
    return cached;
  }

  let result: TextMetrics | null = null;

  if (activeTextMeasurer) {
    const measured = activeTextMeasurer(text, effectiveStyle, maxWidth);
    if (measured) {
      result = measured;
    }
  }

  if (!result) {
    const lineHeight = effectiveStyle.lineHeight ?? Math.round(fontSize * 1.35);
    const hasText = Boolean(text && text.length > 0);
    const content = hasText ? String(text) : 'I'; // Reserve line height even when empty
    const avgCharWidth = fontSize * 0.56;
    const rawWidth = content.length * avgCharWidth;

    if (!Number.isFinite(maxWidth) || maxWidth <= 0 || rawWidth <= maxWidth) {
      result = {
        width: hasText ? Math.ceil(rawWidth + 0.001) : 0,
        height: lineHeight,
        lines: [text ?? ''],
      };
    } else {
      // Greedy word wrap: break at whitespace; split a word only when it alone exceeds the line.
      const charsPerLine = Math.max(1, Math.floor(maxWidth / avgCharWidth));
      const lines: string[] = [];
      let line = '';
      for (const word of content.split(/\s+/).filter((w) => w.length > 0)) {
        const candidate = line.length > 0 ? `${line} ${word}` : word;
        if (candidate.length <= charsPerLine) {
          line = candidate;
          continue;
        }
        if (line.length > 0) lines.push(line);
        let rest = word;
        while (rest.length > charsPerLine) {
          lines.push(rest.slice(0, charsPerLine));
          rest = rest.slice(charsPerLine);
        }
        line = rest;
      }
      if (line.length > 0 || lines.length === 0) lines.push(line);
      const longest = lines.reduce((max, l) => Math.max(max, l.length), 0);
      result = {
        width: Math.min(maxWidth, Math.ceil(longest * avgCharWidth + 0.001)),
        height: lines.length * lineHeight,
        lines,
      };
    }
  }

  if (textMeasureCache.size >= TEXT_MEASURE_CACHE_LIMIT) {
    const oldestKey = textMeasureCache.keys().next().value;
    if (oldestKey !== undefined) {
      textMeasureCache.delete(oldestKey);
    }
  }
  textMeasureCache.set(cacheKey, result);
  return result;
}

const layoutHasPctWidth = new WeakSet<LayoutNode>();
let hasAnyPctWidthLayout = false;

function shiftLayoutNode(node: LayoutNode, dx: number, dy: number): LayoutNode {
  if (Math.abs(dx) < 1e-6 && Math.abs(dy) < 1e-6) return node;
  return cloneLayoutShifted(node, dx, dy);
}

function withModelHeight(node: LayoutNode, newHeight: number): LayoutNode {
  const roundedH = Math.round(newHeight * 100) / 100;
  if (node.modelRect.height === roundedH && node.presentationRect.height === roundedH) {
    return node;
  }
  const modelRect: Rect = { ...node.modelRect, height: roundedH };
  const out: LayoutNode = {
    ...node,
    modelRect,
    presentationRect: { ...modelRect },
  };
  if (hasAnyPctWidthLayout && layoutHasPctWidth.has(node)) {
    layoutHasPctWidth.add(out);
  }
  return out;
}

/**
 * Clean-room Yoga-compatible Flexbox layout engine for the Model Layer.
 * Computes exact { x, y, width, height } rects for every node in the tree,
 * supporting proportional `flex`, `justifyContent`, `alignItems`, `alignSelf`,
 * shrink-to-fit hug-content rows/columns, `gap`, `margin*`, `padding*`,
 * and `position: 'absolute'`.
 */
function resolveDimension(val: number | string | undefined, available: number): number | undefined {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (trimmed.endsWith('%')) {
      const pct = parseFloat(trimmed.slice(0, -1));
      if (Number.isFinite(pct)) return Math.round(((available * pct) / 100) * 3) / 3;
    }
    const parsed = parseFloat(trimmed);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

function applyThemeToStyle(
  node: SceneNodeInput,
  rawStyle: NodeStyle,
  theme?: ThemeEnvironment
): NodeStyle {
  if (!theme) return rawStyle;
  let next: NodeStyle | null = null;
  const ensureCopy = () => {
    if (!next) next = { ...rawStyle };
    return next;
  };

  if (typeof rawStyle.backgroundColor === 'string') {
    const resolvedBg = resolveSemanticColor(rawStyle.backgroundColor, theme.colorScheme);
    if (resolvedBg && resolvedBg !== rawStyle.backgroundColor) {
      ensureCopy().backgroundColor = resolvedBg;
    }
  }
  if (typeof rawStyle.color === 'string') {
    const resolvedColor = resolveSemanticColor(rawStyle.color, theme.colorScheme);
    if (resolvedColor && resolvedColor !== rawStyle.color) {
      ensureCopy().color = resolvedColor;
    }
  }
  if (typeof rawStyle.borderColor === 'string') {
    const resolvedBorder = resolveSemanticColor(rawStyle.borderColor, theme.colorScheme);
    if (resolvedBorder && resolvedBorder !== rawStyle.borderColor) {
      ensureCopy().borderColor = resolvedBorder;
    }
  }

  const isTextLike = node.type === 'Text' || node.type === 'TextInput';
  if (
    isTextLike &&
    node.allowFontScaling !== false &&
    rawStyle.__dynamicTypeScaled !== true &&
    theme.dynamicTypeScale !== 1
  ) {
    const copy = ensureCopy();
    const baseSize = typeof rawStyle.fontSize === 'number' ? rawStyle.fontSize : 16;
    copy.fontSize = scaleFontSize(baseSize, theme.dynamicTypeScale);
    if (typeof rawStyle.lineHeight === 'number' && rawStyle.lineHeight > 0) {
      copy.lineHeight = scaleFontSize(rawStyle.lineHeight, theme.dynamicTypeScale);
    }
    copy.__dynamicTypeScaled = true;
  }

  return next ?? rawStyle;
}

function finiteOr(val: unknown, fallback: number): number {
  return typeof val === 'number' && Number.isFinite(val) ? val : fallback;
}

function finiteNonNeg(val: unknown, fallback = 0): number {
  const n = finiteOr(val, fallback);
  return n < 0 ? 0 : n;
}

function clamp01(val: unknown, fallback: number): number {
  const n = finiteOr(val, fallback);
  return Math.min(1, Math.max(0, n));
}

function normalizeFillRule(rule: unknown): VectorFillRule {
  return rule === 'evenodd' ? 'evenodd' : 'nonzero';
}

function normalizeGradientStops(stops: unknown): VectorGradientStop[] {
  if (!Array.isArray(stops)) return [];
  return stops
    .filter((s): s is VectorGradientStop => Boolean(s && typeof s === 'object'))
    .map((s) => ({
      offset: clamp01(s.offset, 0),
      color: typeof s.color === 'string' ? s.color : '#000000',
    }))
    .sort((a, b) => a.offset - b.offset);
}

function normalizeVectorPaint(paint: VectorPaint | undefined): VectorPaint | undefined {
  if (paint == null) return undefined;
  if (typeof paint === 'string') return paint;
  if (paint.kind === 'solid') {
    return { kind: 'solid', color: typeof paint.color === 'string' ? paint.color : '#000000' };
  }
  if (paint.kind === 'linearGradient') {
    return {
      kind: 'linearGradient',
      x1: finiteOr(paint.x1, 0),
      y1: finiteOr(paint.y1, 0),
      x2: finiteOr(paint.x2, 1),
      y2: finiteOr(paint.y2, 0),
      stops: normalizeGradientStops(paint.stops),
      ...(paint.units ? { units: paint.units } : {}),
    };
  }
  if (paint.kind === 'radialGradient') {
    return {
      kind: 'radialGradient',
      cx: finiteOr(paint.cx, 0.5),
      cy: finiteOr(paint.cy, 0.5),
      r: finiteNonNeg(paint.r, 0.5),
      ...(paint.fx != null ? { fx: finiteOr(paint.fx, 0.5) } : {}),
      ...(paint.fy != null ? { fy: finiteOr(paint.fy, 0.5) } : {}),
      stops: normalizeGradientStops(paint.stops),
      ...(paint.units ? { units: paint.units } : {}),
    };
  }
  return undefined;
}

export function normalizePaintStyle(style: PaintStyle | undefined): PaintStyle | undefined {
  if (!style || typeof style !== 'object') return undefined;
  const out: PaintStyle = {};
  const fill = normalizeVectorPaint(style.fill);
  if (fill !== undefined) out.fill = fill;
  if (style.fillOpacity != null) out.fillOpacity = clamp01(style.fillOpacity, 1);
  if (style.fillRule != null) out.fillRule = normalizeFillRule(style.fillRule);
  const stroke = normalizeVectorPaint(style.stroke);
  if (stroke !== undefined) out.stroke = stroke;
  if (style.strokeOpacity != null) out.strokeOpacity = clamp01(style.strokeOpacity, 1);
  if (style.strokeWidth != null) out.strokeWidth = finiteNonNeg(style.strokeWidth, 1);
  if (
    style.strokeLineCap === 'butt' ||
    style.strokeLineCap === 'round' ||
    style.strokeLineCap === 'square'
  ) {
    out.strokeLineCap = style.strokeLineCap;
  }
  if (
    style.strokeLineJoin === 'miter' ||
    style.strokeLineJoin === 'round' ||
    style.strokeLineJoin === 'bevel'
  ) {
    out.strokeLineJoin = style.strokeLineJoin;
  }
  if (style.strokeMiterLimit != null) {
    out.strokeMiterLimit = Math.max(1, finiteOr(style.strokeMiterLimit, 4));
  }
  if (Array.isArray(style.strokeDashArray)) {
    out.strokeDashArray = style.strokeDashArray
      .filter((n) => typeof n === 'number' && Number.isFinite(n))
      .map((n) => (n < 0 ? 0 : n));
  }
  if (style.strokeDashOffset != null) out.strokeDashOffset = finiteOr(style.strokeDashOffset, 0);
  if (style.opacity != null) out.opacity = clamp01(style.opacity, 1);
  return out;
}

function normalizeVectorTransform(t: VectorTransform | undefined): VectorTransform | undefined {
  if (!t || typeof t !== 'object') return undefined;
  const out: VectorTransform = {};
  if (t.translateX != null) out.translateX = finiteOr(t.translateX, 0);
  if (t.translateY != null) out.translateY = finiteOr(t.translateY, 0);
  if (t.scale != null) out.scale = finiteOr(t.scale, 1);
  if (t.scaleX != null) out.scaleX = finiteOr(t.scaleX, 1);
  if (t.scaleY != null) out.scaleY = finiteOr(t.scaleY, 1);
  if (t.rotate != null) out.rotate = finiteOr(t.rotate, 0);
  if (t.anchorX != null) out.anchorX = finiteOr(t.anchorX, 0.5);
  if (t.anchorY != null) out.anchorY = finiteOr(t.anchorY, 0.5);
  if (Array.isArray(t.matrix) && t.matrix.length === 6) {
    out.matrix = [
      finiteOr(t.matrix[0], 1),
      finiteOr(t.matrix[1], 0),
      finiteOr(t.matrix[2], 0),
      finiteOr(t.matrix[3], 1),
      finiteOr(t.matrix[4], 0),
      finiteOr(t.matrix[5], 0),
    ];
  }
  return out;
}

function normalizePoints(points: unknown): Array<[number, number]> {
  if (!Array.isArray(points)) return [];
  const out: Array<[number, number]> = [];
  for (const pt of points) {
    if (Array.isArray(pt) && pt.length >= 2) {
      out.push([finiteOr(pt[0], 0), finiteOr(pt[1], 0)]);
    }
  }
  return out;
}

export function normalizeVectorDrawOp(op: VectorDrawOp): VectorDrawOp {
  const paint = 'paint' in op ? normalizePaintStyle(op.paint) : undefined;
  const transform = normalizeVectorTransform(op.transform);
  const opacity = op.opacity != null ? clamp01(op.opacity, 1) : undefined;
  const common = {
    ...(paint ? { paint } : {}),
    ...(transform ? { transform } : {}),
    ...(opacity != null ? { opacity } : {}),
  };

  switch (op.type) {
    case 'path': {
      const hasTrim = op.trimStart != null || op.trimEnd != null;
      const trimStart = hasTrim ? clamp01(op.trimStart, 0) : undefined;
      const rawTrimEnd = hasTrim ? clamp01(op.trimEnd, 1) : undefined;
      const trimEnd =
        trimStart != null && rawTrimEnd != null ? Math.max(trimStart, rawTrimEnd) : rawTrimEnd;
      return {
        type: 'path',
        d: typeof op.d === 'string' || Array.isArray(op.d) ? op.d : '',
        ...(op.fillRule != null ? { fillRule: normalizeFillRule(op.fillRule) } : {}),
        ...(trimStart != null ? { trimStart } : {}),
        ...(trimEnd != null ? { trimEnd } : {}),
        ...common,
      };
    }
    case 'rect':
      return {
        type: 'rect',
        x: finiteOr(op.x, 0),
        y: finiteOr(op.y, 0),
        width: finiteNonNeg(op.width, 0),
        height: finiteNonNeg(op.height, 0),
        ...(op.rx != null ? { rx: finiteNonNeg(op.rx, 0) } : {}),
        ...(op.ry != null ? { ry: finiteNonNeg(op.ry, 0) } : {}),
        ...common,
      };
    case 'circle':
      return {
        type: 'circle',
        cx: finiteOr(op.cx, 0),
        cy: finiteOr(op.cy, 0),
        r: finiteNonNeg(op.r, 0),
        ...common,
      };
    case 'ellipse':
      return {
        type: 'ellipse',
        cx: finiteOr(op.cx, 0),
        cy: finiteOr(op.cy, 0),
        rx: finiteNonNeg(op.rx, 0),
        ry: finiteNonNeg(op.ry, 0),
        ...common,
      };
    case 'line':
      return {
        type: 'line',
        x1: finiteOr(op.x1, 0),
        y1: finiteOr(op.y1, 0),
        x2: finiteOr(op.x2, 0),
        y2: finiteOr(op.y2, 0),
        ...common,
      };
    case 'polyline':
      return {
        type: 'polyline',
        points: normalizePoints(op.points),
        ...common,
      };
    case 'polygon':
      return {
        type: 'polygon',
        points: normalizePoints(op.points),
        ...(op.fillRule != null ? { fillRule: normalizeFillRule(op.fillRule) } : {}),
        ...common,
      };
    case 'text':
      return {
        type: 'text',
        x: finiteOr(op.x, 0),
        y: finiteOr(op.y, 0),
        text: typeof op.text === 'string' ? op.text : '',
        ...(op.fontSize != null ? { fontSize: finiteNonNeg(op.fontSize, 16) } : {}),
        ...(typeof op.fontFamily === 'string' ? { fontFamily: op.fontFamily } : {}),
        ...(op.fontWeight != null ? { fontWeight: op.fontWeight } : {}),
        ...(op.textAnchor === 'start' || op.textAnchor === 'middle' || op.textAnchor === 'end'
          ? { textAnchor: op.textAnchor }
          : {}),
        ...common,
      };
    case 'clipPath':
      return {
        type: 'clipPath',
        clipOps: Array.isArray(op.clipOps) ? op.clipOps.map(normalizeVectorDrawOp) : [],
        children: Array.isArray(op.children) ? op.children.map(normalizeVectorDrawOp) : [],
        ...(op.clipRule != null ? { clipRule: normalizeFillRule(op.clipRule) } : {}),
        ...(op.inverse ? { inverse: true } : {}),
        ...(op.blendMode != null ? { blendMode: op.blendMode } : {}),
        ...(transform ? { transform } : {}),
        ...(opacity != null ? { opacity } : {}),
      };
    case 'group':
      return {
        type: 'group',
        ...common,
        ...(op.blendMode != null ? { blendMode: op.blendMode } : {}),
        children: Array.isArray(op.children) ? op.children.map(normalizeVectorDrawOp) : [],
      };
    case 'image':
      return {
        type: 'image',
        imageId: finiteNonNeg(op.imageId, 0),
        x: finiteOr(op.x, 0),
        y: finiteOr(op.y, 0),
        width: finiteNonNeg(op.width, 0),
        height: finiteNonNeg(op.height, 0),
        ...(op.renderingMode != null ? { renderingMode: op.renderingMode } : {}),
        ...(typeof op.tint === 'string' ? { tint: op.tint } : {}),
        ...(op.blendMode != null ? { blendMode: op.blendMode } : {}),
        ...(transform ? { transform } : {}),
        ...(opacity != null ? { opacity } : {}),
      };
  }
}

/**
 * Deterministically validates and clamps a `VectorDrawList` so no op can throw
 * or carry NaN/negative radii or inverted trim ranges (`trimStart > trimEnd`).
 */
export function normalizeVectorDrawList(list: VectorDrawList): VectorDrawList;
export function normalizeVectorDrawList(list: VectorDrawList | undefined): VectorDrawList | undefined;
export function normalizeVectorDrawList(
  list: VectorDrawList | undefined
): VectorDrawList | undefined {
  if (!list || typeof list !== 'object') return undefined;
  const viewBox = list.viewBox
    ? {
        x: finiteOr(list.viewBox.x, 0),
        y: finiteOr(list.viewBox.y, 0),
        width: finiteNonNeg(list.viewBox.width, 0),
        height: finiteNonNeg(list.viewBox.height, 0),
      }
    : undefined;
  const ops = Array.isArray(list.ops)
    ? list.ops
        .filter((op): op is VectorDrawOp => Boolean(op && typeof op === 'object' && typeof op.type === 'string'))
        .map(normalizeVectorDrawOp)
    : [];
  return {
    ...(viewBox ? { viewBox } : {}),
    ops,
  };
}

const DEFAULT_GRID_TRACKS: GridTrackSpec[] = [{ kind: 'fr', value: 1 }];
const MAX_GRID_REPEAT_COUNT = 256;

function tokenizeGridTemplate(raw: string): string[] {
  const tokens: string[] = [];
  let current = '';
  let depth = 0;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]!;
    if (ch === '(') {
      depth += 1;
      current += ch;
    } else if (ch === ')') {
      depth -= 1;
      if (depth < 0) return [];
      current += ch;
    } else if (/\s/.test(ch) && depth === 0) {
      if (current.length > 0) {
        tokens.push(current);
        current = '';
      }
    } else {
      current += ch;
    }
  }
  if (depth !== 0) return [];
  if (current.length > 0) tokens.push(current);
  return tokens;
}

function parseSingleGridTrackToken(token: string): GridTrackSpec | null {
  const t = token.trim().toLowerCase();
  if (!t) return null;
  if (t === 'auto') return { kind: 'auto' };

  const frMatch = /^([0-9]*\.?[0-9]+)fr$/.exec(t);
  if (frMatch) {
    const val = parseFloat(frMatch[1]!);
    if (Number.isFinite(val) && val > 0) return { kind: 'fr', value: val };
    return null;
  }

  const pctMatch = /^([0-9]*\.?[0-9]+)%$/.exec(t);
  if (pctMatch) {
    const val = parseFloat(pctMatch[1]!);
    if (Number.isFinite(val) && val >= 0) return { kind: 'percent', value: val };
    return null;
  }

  const pxMatch = /^([0-9]*\.?[0-9]+)(?:px)?$/.exec(t);
  if (pxMatch) {
    const val = parseFloat(pxMatch[1]!);
    if (Number.isFinite(val) && val >= 0) return { kind: 'px', value: val };
    return null;
  }

  const minmaxMatch = /^minmax\(\s*([^,]+)\s*,\s*([^)]+)\s*\)$/.exec(t);
  if (minmaxMatch) {
    const minSpec = parseSingleGridTrackToken(minmaxMatch[1]!);
    const maxSpec = parseSingleGridTrackToken(minmaxMatch[2]!);
    if (
      !minSpec ||
      !maxSpec ||
      (minSpec.kind !== 'px' && minSpec.kind !== 'percent') ||
      maxSpec.kind === 'minmax'
    ) {
      return null;
    }
    return {
      kind: 'minmax',
      min: minSpec,
      max:
        maxSpec.kind === 'auto'
          ? { kind: 'auto', value: 0 }
          : { kind: maxSpec.kind, value: maxSpec.value },
    };
  }

  return null;
}

/**
 * Parses a CSS/SwiftUI-compatible grid track template (`gridTemplateColumns` / `gridTemplateRows`).
 * Unknown or malformed specs fall back deterministically to a single `1fr` track with zero NaN.
 */
export function parseGridTrackTemplate(
  spec: string | number | Array<string | number> | undefined,
  availableSize = 0,
  gap = 0
): GridTrackSpec[] {
  if (spec == null) return [...DEFAULT_GRID_TRACKS];

  if (typeof spec === 'number') {
    if (!Number.isFinite(spec) || spec < 1) return [...DEFAULT_GRID_TRACKS];
    const count = Math.min(MAX_GRID_REPEAT_COUNT, Math.floor(spec));
    return Array.from({ length: count }, () => ({ kind: 'fr', value: 1 }));
  }

  if (Array.isArray(spec)) {
    if (spec.length === 0) return [...DEFAULT_GRID_TRACKS];
    const parsed: GridTrackSpec[] = [];
    for (const item of spec) {
      if (typeof item === 'number') {
        if (!Number.isFinite(item) || item < 0) return [...DEFAULT_GRID_TRACKS];
        parsed.push({ kind: 'px', value: item });
      } else if (typeof item === 'string') {
        const sub = parseGridTrackTemplate(item, availableSize, gap);
        const tokens = tokenizeGridTemplate(item.trim());
        if (tokens.length === 0) return [...DEFAULT_GRID_TRACKS];
        // Validate single-string entry directly
        if (tokens.length === 1 && !tokens[0]!.toLowerCase().startsWith('repeat(')) {
          const single = parseSingleGridTrackToken(tokens[0]!);
          if (!single) return [...DEFAULT_GRID_TRACKS];
          parsed.push(single);
        } else {
          parsed.push(...sub);
        }
      } else {
        return [...DEFAULT_GRID_TRACKS];
      }
    }
    return parsed.length > 0 ? parsed : [...DEFAULT_GRID_TRACKS];
  }

  if (typeof spec !== 'string') return [...DEFAULT_GRID_TRACKS];
  const trimmed = spec.trim();
  if (!trimmed) return [...DEFAULT_GRID_TRACKS];

  const tokens = tokenizeGridTemplate(trimmed);
  if (tokens.length === 0) return [...DEFAULT_GRID_TRACKS];

  const out: GridTrackSpec[] = [];
  const safeAvail = finiteNonNeg(availableSize, 0);
  const safeGap = finiteNonNeg(gap, 0);

  for (const token of tokens) {
    const repeatMatch = /^repeat\(\s*([^,]+)\s*,\s*(.+)\s*\)$/i.exec(token.trim());
    if (repeatMatch) {
      const countRaw = repeatMatch[1]!.trim().toLowerCase();
      const bodyRaw = repeatMatch[2]!.trim();
      const bodyTokens = tokenizeGridTemplate(bodyRaw);
      if (bodyTokens.length === 0) return [...DEFAULT_GRID_TRACKS];
      const bodyTracks: GridTrackSpec[] = [];
      for (const bt of bodyTokens) {
        const parsedTrack = parseSingleGridTrackToken(bt);
        if (!parsedTrack) return [...DEFAULT_GRID_TRACKS];
        bodyTracks.push(parsedTrack);
      }

      let count: number;
      if (countRaw === 'auto-fill' || countRaw === 'auto-fit') {
        const minTrackWidth = bodyTracks.reduce((sum, tr) => {
          if (tr.kind === 'px') return sum + tr.value;
          if (tr.kind === 'percent') return sum + (safeAvail * tr.value) / 100;
          if (tr.kind === 'minmax') {
            return (
              sum +
              (tr.min.kind === 'px' ? tr.min.value : (safeAvail * tr.min.value) / 100)
            );
          }
          return sum + 64;
        }, 0);
        const unitSize = Math.max(1, minTrackWidth + safeGap * Math.max(0, bodyTracks.length - 1));
        count = Math.max(1, Math.floor((safeAvail + safeGap) / (unitSize + safeGap)));
      } else {
        if (!/^\d+$/.test(countRaw)) return [...DEFAULT_GRID_TRACKS];
        count = parseInt(countRaw, 10);
        if (!Number.isFinite(count) || count < 1) return [...DEFAULT_GRID_TRACKS];
      }

      const capped = Math.min(MAX_GRID_REPEAT_COUNT, count);
      for (let i = 0; i < capped; i++) {
        for (const bt of bodyTracks) {
          out.push(bt);
        }
      }
      continue;
    }

    const single = parseSingleGridTrackToken(token);
    if (!single) return [...DEFAULT_GRID_TRACKS];
    out.push(single);
  }

  return out.length > 0 ? out : [...DEFAULT_GRID_TRACKS];
}

/**
 * Resolves grid track pixel sizes deterministically given available axis space and gap.
 * Guarantees every returned track size is finite and >= 0.
 */
export function resolveGridTrackSizes(
  tracks: GridTrackSpec[],
  availableSize: number,
  gap = 0,
  autoSizes?: number[]
): number[] {
  const safeTracks = tracks.length > 0 ? tracks : DEFAULT_GRID_TRACKS;
  const safeAvail = finiteNonNeg(availableSize, 0);
  const safeGap = finiteNonNeg(gap, 0);
  const totalGap = safeGap * Math.max(0, safeTracks.length - 1);

  const sizes = new Array<number>(safeTracks.length).fill(0);
  let fixedSum = 0;
  let totalFr = 0;

  for (let i = 0; i < safeTracks.length; i++) {
    const tr = safeTracks[i]!;
    if (tr.kind === 'px') {
      sizes[i] = finiteNonNeg(tr.value, 0);
      fixedSum += sizes[i]!;
    } else if (tr.kind === 'percent') {
      sizes[i] = (safeAvail * finiteNonNeg(tr.value, 0)) / 100;
      fixedSum += sizes[i]!;
    } else if (tr.kind === 'auto') {
      sizes[i] = finiteNonNeg(autoSizes?.[i], 0);
      fixedSum += sizes[i]!;
    } else if (tr.kind === 'fr') {
      totalFr += finiteNonNeg(tr.value, 1);
    } else if (tr.kind === 'minmax') {
      const minPx =
        tr.min.kind === 'px'
          ? finiteNonNeg(tr.min.value, 0)
          : (safeAvail * finiteNonNeg(tr.min.value, 0)) / 100;
      if (tr.max.kind === 'fr') {
        sizes[i] = minPx;
        totalFr += finiteNonNeg(tr.max.value, 1);
      } else if (tr.max.kind === 'px') {
        sizes[i] = Math.max(minPx, finiteNonNeg(tr.max.value, minPx));
        fixedSum += sizes[i]!;
      } else if (tr.max.kind === 'percent') {
        sizes[i] = Math.max(minPx, (safeAvail * finiteNonNeg(tr.max.value, 0)) / 100);
        fixedSum += sizes[i]!;
      } else {
        sizes[i] = Math.max(minPx, finiteNonNeg(autoSizes?.[i], minPx));
        fixedSum += sizes[i]!;
      }
    }
  }

  const remaining = Math.max(0, safeAvail - fixedSum - totalGap);
  if (totalFr > 0) {
    for (let i = 0; i < safeTracks.length; i++) {
      const tr = safeTracks[i]!;
      if (tr.kind === 'fr') {
        sizes[i] = (remaining * finiteNonNeg(tr.value, 1)) / totalFr;
      } else if (tr.kind === 'minmax' && tr.max.kind === 'fr') {
        const share = (remaining * finiteNonNeg(tr.max.value, 1)) / totalFr;
        sizes[i] = Math.max(sizes[i]!, share);
      }
    }
  }

  return sizes.map((s) => Math.round(finiteNonNeg(s, 0) * 100) / 100);
}

/**
 * Cross-frame incremental subtree layout cache:
 * `WeakMap<SceneNodeInput, CrossFrameNodeCache>` keyed by
 * `(textMeasurerVersion, available.width, available.height, stretchCrossAxis, borderBox, theme, keyboard)`.
 *
 * Each cached node stores a single flat entry with an inline FNV-1a structural hash over its own
 * properties, style/props/glass/theme scalars, and child cache references — zero intermediate
 * `NodeSnapshot` or shallow style/props clone allocations on cold/fresh trees — while guaranteeing
 * in-place mutations to a `SceneNodeInput` or any descendant NEVER return stale layouts.
 *
 * Because `layoutNode` never mutates returned `LayoutNode` trees in place, static subtrees at
 * identical `(x, y)` return the exact cached `LayoutNode` reference (O(1), zero allocations),
 * enabling `prev === next` short-circuiting in `computeDamageRects`.
 */
const SNAP_FLAG_DYNAMIC_PRESENTATION = 1;
const SNAP_FLAG_KEYBOARD_AVOIDING = 2;

const OPT_MASK_STRETCH = 1;
const OPT_MASK_BORDER_BOX = 2;
const OPT_MASK_HAS_THEME = 4;
const OPT_MASK_HAS_KB_FRAME = 8;
const OPT_MASK_HAS_KB_H = 16;

const _hashF64 = new Float64Array(1);
const _hashU32 = new Uint32Array(_hashF64.buffer);

function hashNum(h: number, n: number): number {
  if (n === (n | 0)) {
    return Math.imul(h ^ (n | 0), 16777619);
  }
  if (n !== n) {
    return Math.imul(h ^ 0x7fc00001, 16777619);
  }
  _hashF64[0] = n;
  h = Math.imul(h ^ _hashU32[0]!, 16777619);
  return Math.imul(h ^ _hashU32[1]!, 16777619);
}

function hashStr(h: number, s: string): number {
  const len = s.length;
  h = Math.imul(h ^ len, 16777619);
  for (let i = 0; i < len; i++) {
    h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  }
  return h;
}

const KEY_HASH_CACHE: Record<string, number> = Object.create(null);

function hashKey(k: string): number {
  let kh = KEY_HASH_CACHE[k];
  if (kh === undefined) {
    kh = hashStr(2166136261 | 0, k);
    KEY_HASH_CACHE[k] = kh;
  }
  return kh;
}

function hashRecord(h: number, rec: Record<string, unknown>): number {
  let count = 0;
  for (const k in rec) {
    count++;
    h = Math.imul(h ^ hashKey(k), 16777619);
    const v = rec[k];
    if (typeof v === 'number') {
      h = hashNum(h, v);
    } else if (typeof v === 'string') {
      h = hashStr(h, v);
    } else if (v === undefined) {
      h = Math.imul(h ^ 0x101, 16777619);
    } else if (v === null) {
      h = Math.imul(h ^ 0x202, 16777619);
    } else if (typeof v === 'boolean') {
      h = Math.imul(h ^ (v ? 0x303 : 0x404), 16777619);
    } else if (Array.isArray(v)) {
      const len = v.length;
      h = Math.imul(h ^ (len + 0x505), 16777619);
      for (let i = 0; i < len; i++) {
        const item = v[i];
        if (typeof item === 'number') h = hashNum(h, item);
        else if (typeof item === 'string') h = hashStr(h, item);
        else h = Math.imul(h ^ 0x606, 16777619);
      }
    } else if (typeof v === 'object') {
      const sub = v as Record<string, unknown>;
      for (const sk in sub) {
        h = Math.imul(h ^ hashKey(sk), 16777619);
        const sv = sub[sk];
        if (typeof sv === 'number') h = hashNum(h, sv);
        else if (typeof sv === 'string') h = hashStr(h, sv);
        else if (typeof sv === 'boolean') h = Math.imul(h ^ (sv ? 0x707 : 0x808), 16777619);
        else if (Array.isArray(sv)) {
          const slen = sv.length;
          h = Math.imul(h ^ slen, 16777619);
          for (let i = 0; i < slen; i++) {
            const si = sv[i];
            if (typeof si === 'number') h = hashNum(h, si);
            else if (typeof si === 'string') h = hashStr(h, si);
          }
        }
      }
    }
  }
  return Math.imul(h ^ count, 16777619);
}

function computeNodeSelfHash(node: SceneNodeInput): number {
  let h = 2166136261 | 0;
  if (node.placeholder !== undefined) h = hashStr(h ^ 0x33, node.placeholder);
  if (node.scrollOffset !== undefined) h = hashNum(h ^ 0x44, node.scrollOffset);
  if (node.allowFontScaling !== undefined) h = Math.imul(h ^ (node.allowFontScaling ? 0x55 : 0x56), 16777619);
  if (node.svgPath !== undefined) h = hashStr(h ^ 0x66, node.svgPath);
  if (node.sfSymbol !== undefined) h = hashStr(h ^ 0x77, node.sfSymbol);
  if (node.systemImage !== undefined) h = hashStr(h ^ 0x88, node.systemImage);

  const s = node.style;
  if (s !== undefined) {
    h = hashRecord(h ^ 0x99, s as Record<string, unknown>);
  }
  const t = node.theme;
  if (t !== undefined) {
    h = Math.imul(h ^ 0xaa, 16777619);
    if (t.colorScheme !== undefined) h = hashStr(h, t.colorScheme);
    if (t.dynamicTypeScale !== undefined) h = hashNum(h, t.dynamicTypeScale);
  }
  const g = node.glassEffect;
  if (g !== undefined) {
    h = Math.imul(h ^ 0xbb, 16777619);
    if (g.material !== undefined) h = hashStr(h, g.material);
    if (g.blurRadius !== undefined) h = hashNum(h, g.blurRadius);
    if (g.tintColor !== undefined) h = hashStr(h, g.tintColor);
    if (g.refraction !== undefined) h = hashNum(h, g.refraction);
  }
  const p = node.props;
  if (p !== undefined) {
    h = hashRecord(h ^ 0xcc, p as Record<string, unknown>);
  }
  const virt = node.virtualization;
  if (virt !== undefined) {
    h = Math.imul(h ^ 0xdd, 16777619);
    if (virt.totalContentSize !== undefined) h = hashNum(h, virt.totalContentSize);
  }
  const vdl = node.vectorDrawList ?? p?.vectorDrawList;
  if (vdl !== undefined) {
    h = Math.imul(h ^ (Array.isArray(vdl.ops) ? vdl.ops.length + 0xee : 0xed), 16777619);
  }
  return h;
}

interface CrossFrameLayoutEntry {
  x: number;
  y: number;
  result: LayoutNode;
}

interface CrossFrameNodeCache {
  inputRef: SceneNodeInput;
  lastMatchedNode: SceneNodeInput | null;
  type: string;
  testID: string | undefined;
  text: string | undefined;
  styleRef: NodeStyle | undefined;
  propsRef: SceneNodeProps | undefined;
  vdlRef: VectorDrawList | undefined;
  childrenRef: SceneNodeInput[] | undefined;
  childEntries: CrossFrameNodeCache[] | null;
  selfHash: number;
  flags: number; // bit 0: hasDynamicPresentation, bit 1: hasKeyboardAvoiding
  lastValidatedPassId: number;
  // Inline fast slot 0 (zero string allocation for single-constraint nodes).
  mv0: number;
  aw0: number;
  ah0: number;
  optMask0: number;
  themeCs0: string | undefined;
  themeDt0: number | undefined;
  kbH0: number;
  kbFrame0: Rect | undefined;
  x0: number;
  y0: number;
  result0: LayoutNode | null;
  // Inline fast slot 1 (handles 2-pass row/grid pre-measure + final placement with zero Map/string alloc).
  mv1: number;
  aw1: number;
  ah1: number;
  optMask1: number;
  x1: number;
  y1: number;
  result1: LayoutNode | null;
  extra: Map<string, CrossFrameLayoutEntry> | null;
}

const EMPTY_SCENE_CHILDREN: SceneNodeInput[] = [];
const CROSS_FRAME_EXTRA_ENTRY_LIMIT = 7;
const crossFrameLayoutCache = new WeakMap<SceneNodeInput, CrossFrameNodeCache>();
const recentRootLayouts: Array<{ input: SceneNodeInput; entry: CrossFrameNodeCache }> = [];
let passMatchedEntries: Map<SceneNodeInput, CrossFrameNodeCache> | null = null;
let layoutPassCounter = 0;

function sameInputValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a === 'function' || typeof b === 'function') return false;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!sameInputValue(a[i], b[i])) return false;
    }
    return true;
  }
  if (Array.isArray(b)) return false;
  if (a instanceof Uint8Array || b instanceof Uint8Array) {
    if (!(a instanceof Uint8Array) || !(b instanceof Uint8Array) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
  }
  const objA = a as Record<string, unknown>;
  const objB = b as Record<string, unknown>;
  let extra = 0;
  for (const k in objB) {
    const vb = objB[k];
    if (!sameInputValue(objA[k], vb) || (vb === undefined && !(k in objA))) return false;
    extra--;
  }
  for (const _ in objA) extra++;
  return extra === 0;
}

function sameInputOwnAndHash(node: SceneNodeInput, prevEntry: CrossFrameNodeCache): boolean {
  const prevInput = prevEntry.inputRef;
  if (
    node.type !== prevEntry.type ||
    node.testID !== prevEntry.testID ||
    node.text !== prevEntry.text ||
    node.key !== prevInput.key ||
    prevInput.style !== prevEntry.styleRef ||
    prevInput.props !== prevEntry.propsRef
  ) {
    return false;
  }

  let h = 2166136261 | 0;
  if (node.placeholder !== undefined) h = hashStr(h ^ 0x33, node.placeholder);
  if (node.scrollOffset !== undefined) h = hashNum(h ^ 0x44, node.scrollOffset);
  if (node.allowFontScaling !== undefined) h = Math.imul(h ^ (node.allowFontScaling ? 0x55 : 0x56), 16777619);
  if (node.svgPath !== undefined) h = hashStr(h ^ 0x66, node.svgPath);
  if (node.sfSymbol !== undefined) h = hashStr(h ^ 0x77, node.sfSymbol);
  if (node.systemImage !== undefined) h = hashStr(h ^ 0x88, node.systemImage);

  const s = node.style as Record<string, unknown> | undefined;
  const ps = prevInput.style as Record<string, unknown> | undefined;
  if (s === ps) {
    if (s !== undefined) {
      h = hashRecord(h ^ 0x99, s);
    }
  } else if (
    s !== null &&
    ps !== null &&
    typeof s === 'object' &&
    typeof ps === 'object' &&
    !Array.isArray(s) &&
    !Array.isArray(ps)
  ) {
    let sh = h ^ 0x99;
    let countB = 0;
    for (const k in s) {
      countB++;
      const vb = s[k];
      const va = ps[k];
      sh = Math.imul(sh ^ hashKey(k), 16777619);
      if (typeof vb === 'number') {
        if (va !== vb && !(va !== va && vb !== vb)) return false;
        if (vb === 0 && !Object.is(va, vb)) return false;
        sh = hashNum(sh, vb);
      } else if (typeof vb === 'string') {
        if (va !== vb) return false;
        sh = hashStr(sh, vb);
      } else if (vb === undefined) {
        if (va !== undefined || !(k in ps)) return false;
        sh = Math.imul(sh ^ 0x101, 16777619);
      } else if (vb === null) {
        if (va !== null) return false;
        sh = Math.imul(sh ^ 0x202, 16777619);
      } else if (typeof vb === 'boolean') {
        if (va !== vb) return false;
        sh = Math.imul(sh ^ (vb ? 0x303 : 0x404), 16777619);
      } else {
        if (!sameInputValue(va, vb)) return false;
        if (Array.isArray(vb)) {
          const len = vb.length;
          sh = Math.imul(sh ^ (len + 0x505), 16777619);
          for (let i = 0; i < len; i++) {
            const item = vb[i];
            if (typeof item === 'number') sh = hashNum(sh, item);
            else if (typeof item === 'string') sh = hashStr(sh, item);
            else sh = Math.imul(sh ^ 0x606, 16777619);
          }
        } else if (typeof vb === 'object') {
          const sub = vb as Record<string, unknown>;
          for (const sk in sub) {
            sh = Math.imul(sh ^ hashKey(sk), 16777619);
            const sv = sub[sk];
            if (typeof sv === 'number') sh = hashNum(sh, sv);
            else if (typeof sv === 'string') sh = hashStr(sh, sv);
            else if (typeof sv === 'boolean') sh = Math.imul(sh ^ (sv ? 0x707 : 0x808), 16777619);
            else if (Array.isArray(sv)) {
              const slen = sv.length;
              sh = Math.imul(sh ^ slen, 16777619);
              for (let i = 0; i < slen; i++) {
                const si = sv[i];
                if (typeof si === 'number') sh = hashNum(sh, si);
                else if (typeof si === 'string') sh = hashStr(sh, si);
              }
            }
          }
        }
      }
    }
    let countA = 0;
    for (const _ in ps) countA++;
    if (countA !== countB) return false;
    h = Math.imul(sh ^ countB, 16777619);
  } else {
    return false;
  }

  const a = prevInput as unknown as Record<string, unknown>;
  const b = node as unknown as Record<string, unknown>;
  let extra = 0;
  for (const k in b) {
    if (k === 'children') continue;
    extra--;
    const vb = b[k];
    if (k === 'style') {
      if (vb === undefined && !(k in a)) return false;
      continue;
    }
    if (k === 'type' || k === 'testID' || k === 'text' || k === 'key') {
      if (vb === undefined && !(k in a)) return false;
      continue;
    }
    if (!sameInputValue(a[k], vb) || (vb === undefined && !(k in a))) return false;
  }
  for (const k in a) {
    if (k === 'children') continue;
    extra++;
  }
  if (extra !== 0) return false;

  const t = node.theme;
  if (t !== undefined) {
    h = Math.imul(h ^ 0xaa, 16777619);
    if (t.colorScheme !== undefined) h = hashStr(h, t.colorScheme);
    if (t.dynamicTypeScale !== undefined) h = hashNum(h, t.dynamicTypeScale);
  }
  const g = node.glassEffect;
  if (g !== undefined) {
    h = Math.imul(h ^ 0xbb, 16777619);
    if (g.material !== undefined) h = hashStr(h, g.material);
    if (g.blurRadius !== undefined) h = hashNum(h, g.blurRadius);
    if (g.tintColor !== undefined) h = hashStr(h, g.tintColor);
    if (g.refraction !== undefined) h = hashNum(h, g.refraction);
  }
  const p = node.props;
  if (p !== undefined) {
    h = hashRecord(h ^ 0xcc, p as Record<string, unknown>);
  }
  const virt = node.virtualization;
  if (virt !== undefined) {
    h = Math.imul(h ^ 0xdd, 16777619);
    if (virt.totalContentSize !== undefined) h = hashNum(h, virt.totalContentSize);
  }
  const vdl = node.vectorDrawList ?? p?.vectorDrawList;
  if (vdl !== undefined) {
    h = Math.imul(h ^ (Array.isArray(vdl.ops) ? vdl.ops.length + 0xee : 0xed), 16777619);
  }
  return h === prevEntry.selfHash;
}

function matchesPrevEntry(
  node: SceneNodeInput,
  prevEntry: CrossFrameNodeCache,
  passId: number
): boolean {
  if (passMatchedEntries?.get(node) === prevEntry) return true;
  if (prevEntry.inputRef === node) {
    return isEntryValid(node, prevEntry, passId);
  }
  if ((prevEntry.flags & SNAP_FLAG_DYNAMIC_PRESENTATION) !== 0) return false;
  if (!isNodeCacheable(node)) return false;
  if (!sameInputOwnAndHash(node, prevEntry)) return false;

  const children = node.children;
  const childEntries = prevEntry.childEntries;
  const childCount = children ? children.length : 0;
  const snapCount = childEntries ? childEntries.length : 0;
  if (childCount !== snapCount) return false;
  for (let i = 0; i < childCount; i++) {
    if (!matchesPrevEntry(children![i]!, childEntries![i]!, passId)) {
      if (passMatchedEntries) {
        for (let j = 0; j < i; j++) {
          passMatchedEntries.set(children![j]!, childEntries![j]!);
        }
      }
      return false;
    }
  }
  return true;
}

function isNodeCacheable(node: SceneNodeInput): boolean {
  // Style masks hold nested SceneNodeInput trees that are laid out lazily during painting.
  if (node.style?.mask) return false;
  return true;
}

function computeOwnFlags(node: SceneNodeInput): number {
  let flags = 0;
  if (
    node.spring ||
    node.timing ||
    node.editable ||
    node.type === 'TextInput' ||
    node.focused !== undefined
  ) {
    flags |= SNAP_FLAG_DYNAMIC_PRESENTATION;
  }
  if (node.props?.keyboardAvoiding && node.props.keyboardAvoiding.enabled !== false) {
    flags |= SNAP_FLAG_KEYBOARD_AVOIDING;
  }
  return flags;
}

function createTrackingEntry(node: SceneNodeInput, passId: number, registerIfMissing = false): CrossFrameNodeCache {
  const children = node.children;
  const childCount = children ? children.length : 0;
  let childEntries: CrossFrameNodeCache[] | null = null;
  let flags = computeOwnFlags(node);

  if (childCount > 0) {
    childEntries = new Array<CrossFrameNodeCache>(childCount);
    for (let i = 0; i < childCount; i++) {
      const child = children![i]!;
      let childEntry = passMatchedEntries?.get(child) ?? crossFrameLayoutCache.get(child);
      if (!childEntry || (childEntry.lastValidatedPassId !== passId && !passMatchedEntries?.has(child))) {
        childEntry = createTrackingEntry(child, passId, true);
      }
      childEntries[i] = childEntry;
      flags |= childEntry.flags;
    }
  }

  const p = node.props;
  const entry: CrossFrameNodeCache = {
    inputRef: node,
    lastMatchedNode: null,
    type: node.type,
    testID: node.testID,
    text: node.text,
    styleRef: node.style,
    propsRef: p,
    vdlRef: node.vectorDrawList ?? p?.vectorDrawList,
    childrenRef: children,
    childEntries,
    selfHash: computeNodeSelfHash(node),
    flags,
    lastValidatedPassId: passId,
    mv0: -1,
    aw0: 0,
    ah0: 0,
    optMask0: 0,
    themeCs0: undefined,
    themeDt0: undefined,
    kbH0: 0,
    kbFrame0: undefined,
    x0: 0,
    y0: 0,
    result0: null,
    mv1: -1,
    aw1: 0,
    ah1: 0,
    optMask1: 0,
    x1: 0,
    y1: 0,
    result1: null,
    extra: null,
  };
  if (registerIfMissing) {
    crossFrameLayoutCache.set(node, entry);
  }
  return entry;
}

function populateEntryMetadata(entry: CrossFrameNodeCache, node: SceneNodeInput, passId: number): void {
  const children = node.children;
  const childCount = children ? children.length : 0;
  let childEntries: CrossFrameNodeCache[] | null = null;
  let flags = computeOwnFlags(node);

  if (childCount > 0) {
    childEntries = new Array<CrossFrameNodeCache>(childCount);
    for (let i = 0; i < childCount; i++) {
      const child = children![i]!;
      let childEntry = passMatchedEntries?.get(child) ?? crossFrameLayoutCache.get(child);
      if (!childEntry || (childEntry.lastValidatedPassId !== passId && !passMatchedEntries?.has(child))) {
        childEntry = createTrackingEntry(child, passId, true);
      }
      childEntries[i] = childEntry;
      flags |= childEntry.flags;
    }
  }

  const p = node.props;
  entry.inputRef = node;
  entry.lastMatchedNode = null;
  entry.type = node.type;
  entry.testID = node.testID;
  entry.text = node.text;
  entry.styleRef = node.style;
  entry.propsRef = p;
  entry.vdlRef = node.vectorDrawList ?? p?.vectorDrawList;
  entry.childrenRef = children;
  entry.childEntries = childEntries;
  entry.selfHash = computeNodeSelfHash(node);
  entry.flags = flags;
  entry.lastValidatedPassId = passId;
}

function isEntryValid(node: SceneNodeInput, entry: CrossFrameNodeCache, passId: number): boolean {
  if (entry.lastValidatedPassId === passId) return true;

  if (
    node.type !== entry.type ||
    node.testID !== entry.testID ||
    node.text !== entry.text ||
    node.style !== entry.styleRef ||
    node.props !== entry.propsRef ||
    (node.vectorDrawList ?? node.props?.vectorDrawList) !== entry.vdlRef ||
    node.children !== entry.childrenRef
  ) {
    return false;
  }

  if (computeNodeSelfHash(node) !== entry.selfHash) {
    return false;
  }

  const children = node.children;
  const childEntries = entry.childEntries;
  const childCount = children ? children.length : 0;
  const snapCount = childEntries ? childEntries.length : 0;
  if (childCount !== snapCount) return false;
  for (let i = 0; i < childCount; i++) {
    const child = children![i]!;
    const expectedEntry = childEntries![i]!;
    if (crossFrameLayoutCache.get(child) !== expectedEntry) {
      return false;
    }
    if (!isEntryValid(child, expectedEntry, passId)) {
      return false;
    }
  }

  entry.lastValidatedPassId = passId;
  return true;
}

const layoutShiftOrigins = new WeakMap<LayoutNode, { from: LayoutNode; dx: number; dy: number }>();
const immutableLayoutNodes = new WeakSet<LayoutNode>();
const reusableLayoutNodes = new WeakSet<LayoutNode>();
const a11yNodeCache = new WeakMap<LayoutNode, AccessibilityNode | null>();
const EMPTY_LAYOUT_CHILDREN: LayoutNode[] = [];
let shiftCloneExact = true;

/**
 * Where a moved result was laid out at first. Rects are rounded to hundredths, so moving the last result again
 * at every frame of a scroll would add up those roundings and leave the contents beside their place.
 */
const firstPlace = new WeakMap<LayoutNode, { result: LayoutNode; x: number; y: number }>();

/**
 * If `node` was produced by shifting another `LayoutNode` subtree by an exact `(dx, dy)`
 * without changing any other property, returns that source node and shift.
 */
export function getLayoutShiftOrigin(
  node: LayoutNode
): { from: LayoutNode; dx: number; dy: number } | undefined {
  return layoutShiftOrigins.get(node);
}

function cloneLayoutShiftedInner(
  node: LayoutNode,
  dx: number,
  dy: number,
  shift: boolean,
  shareImmutable: boolean,
  intDx: boolean,
  intDy: boolean
): LayoutNode {
  const m = node.modelRect;
  const p = node.presentationRect;
  let modelRect: Rect;
  let presentationRect: Rect;
  if (shift) {
    const mx = intDx && (m.x | 0) === m.x ? m.x + dx : Math.round((m.x + dx) * 100) / 100;
    const my = intDy && (m.y | 0) === m.y ? m.y + dy : Math.round((m.y + dy) * 100) / 100;
    modelRect = { x: mx, y: my, width: m.width, height: m.height };
    if (m === p || (m.x === p.x && m.y === p.y && m.width === p.width && m.height === p.height)) {
      presentationRect = shareImmutable ? modelRect : { x: mx, y: my, width: p.width, height: p.height };
      if (!Object.is(m.x + dx, mx) || !Object.is(m.y + dy, my)) {
        shiftCloneExact = false;
      }
    } else {
      const px = intDx && (p.x | 0) === p.x ? p.x + dx : Math.round((p.x + dx) * 100) / 100;
      const py = intDy && (p.y | 0) === p.y ? p.y + dy : Math.round((p.y + dy) * 100) / 100;
      presentationRect = { x: px, y: py, width: p.width, height: p.height };
      if (
        !Object.is(m.x + dx, mx) ||
        !Object.is(m.y + dy, my) ||
        !Object.is(p.x + dx, px) ||
        !Object.is(p.y + dy, py)
      ) {
        shiftCloneExact = false;
      }
    }
  } else {
    modelRect = { x: m.x, y: m.y, width: m.width, height: m.height };
    presentationRect = { x: p.x, y: p.y, width: p.width, height: p.height };
  }
  const srcChildren = node.children;
  const len = srcChildren.length;
  let children: LayoutNode[];
  if (len === 0) {
    children = shareImmutable ? EMPTY_LAYOUT_CHILDREN : [];
  } else {
    children = new Array<LayoutNode>(len);
    for (let i = 0; i < len; i++) {
      children[i] = cloneLayoutShiftedInner(srcChildren[i]!, dx, dy, shift, shareImmutable, intDx, intDy);
    }
  }
  return shareImmutable
    ? {
        ...node,
        modelRect,
        presentationRect,
        children,
      }
    : {
        ...node,
        modelRect,
        presentationRect,
        presentationTransform: { ...node.presentationTransform },
        ...(node.scrollMetrics ? { scrollMetrics: { ...node.scrollMetrics } } : {}),
        glassEffect: node.glassEffect ? { ...node.glassEffect } : undefined,
        children,
      };
}

function cloneLayoutShifted(
  node: LayoutNode,
  dx: number,
  dy: number,
  shareImmutable = false,
  origin?: { from: LayoutNode; dx: number; dy: number; exact: boolean }
): LayoutNode {
  const shift = !(Math.abs(dx) < 1e-6 && Math.abs(dy) < 1e-6);
  shiftCloneExact = true;
  const out = cloneLayoutShiftedInner(
    node,
    dx,
    dy,
    shift,
    shareImmutable,
    (dx | 0) === dx,
    (dy | 0) === dy
  );
  if (shareImmutable && shift) {
    const src = origin ? origin.from : node;
    // Break any prior frame's shift link so continuous scrolling never chains old frames.
    layoutShiftOrigins.delete(src);
    if (shiftCloneExact && (!origin || origin.exact)) {
      layoutShiftOrigins.set(out, origin ? { from: origin.from, dx: origin.dx, dy: origin.dy } : { from: node, dx, dy });
    }
  }
  if (hasAnyPctWidthLayout && layoutHasPctWidth.has(node)) {
    layoutHasPctWidth.add(out);
  }
  return out;
}

function buildLayoutCacheKey(available: Rect, options: ComputeLayoutOptions): string {
  const kbFrame = options.keyboardFrame && options.keyboardFrame.height > 0 ? options.keyboardFrame : null;
  const kbH = !kbFrame && options.keyboardHeight && options.keyboardHeight > 0 ? options.keyboardHeight : 0;
  const kbKey = kbFrame
    ? `${kbFrame.x},${kbFrame.y},${kbFrame.width},${kbFrame.height}`
    : kbH > 0
      ? `h:${kbH}`
      : '';
  const theme = options.theme;
  const themeKey = theme ? `${theme.colorScheme ?? ''}:${theme.dynamicTypeScale ?? ''}` : '';
  return `${textMeasurerVersion}|${available.width}|${available.height}|${
    options.stretchCrossAxis === false ? 0 : 1
  }|${options.borderBox ? 1 : 0}|${themeKey}|${kbKey}`;
}

function computeOptMask(
  options: ComputeLayoutOptions,
  kbFrame: Rect | null,
  kbH: number
): number {
  let mask = options.stretchCrossAxis === false ? 0 : OPT_MASK_STRETCH;
  if (options.borderBox) mask |= OPT_MASK_BORDER_BOX;
  if (options.theme) mask |= OPT_MASK_HAS_THEME;
  if (kbFrame) mask |= OPT_MASK_HAS_KB_FRAME;
  else if (kbH > 0) mask |= OPT_MASK_HAS_KB_H;
  return mask;
}

function slot0Matches(
  entry: CrossFrameNodeCache,
  available: Rect,
  options: ComputeLayoutOptions,
  optMask: number,
  kbFrame: Rect | null,
  kbH: number
): boolean {
  if (
    entry.result0 === null ||
    entry.mv0 !== textMeasurerVersion ||
    entry.aw0 !== available.width ||
    entry.ah0 !== available.height ||
    entry.optMask0 !== optMask
  ) {
    return false;
  }
  if ((optMask & OPT_MASK_HAS_THEME) !== 0) {
    const t = options.theme!;
    if (entry.themeCs0 !== t.colorScheme || entry.themeDt0 !== t.dynamicTypeScale) {
      return false;
    }
  }
  if ((optMask & OPT_MASK_HAS_KB_FRAME) !== 0) {
    const ef = entry.kbFrame0;
    if (
      !ef ||
      ef.x !== kbFrame!.x ||
      ef.y !== kbFrame!.y ||
      ef.width !== kbFrame!.width ||
      ef.height !== kbFrame!.height
    ) {
      return false;
    }
  } else if ((optMask & OPT_MASK_HAS_KB_H) !== 0) {
    if (entry.kbH0 !== kbH) return false;
  }
  return true;
}

function bindPrevEntryTree(node: SceneNodeInput, entry: CrossFrameNodeCache, passId: number): void {
  const p = node.props;
  entry.inputRef = node;
  entry.lastMatchedNode = null;
  entry.styleRef = node.style;
  entry.propsRef = p;
  entry.vdlRef = node.vectorDrawList ?? p?.vectorDrawList;
  entry.childrenRef = node.children;
  entry.lastValidatedPassId = passId;
  crossFrameLayoutCache.set(node, entry);
  const children = node.children;
  const childEntries = entry.childEntries;
  if (children && childEntries) {
    for (let i = 0; i < children.length; i++) {
      bindPrevEntryTree(children[i]!, childEntries[i]!, passId);
    }
  }
}

function layoutCached(
  passId: number,
  node: SceneNodeInput,
  available: Rect,
  options: ComputeLayoutOptions,
  prevMatch: CrossFrameNodeCache | null = null
): LayoutNode {
  if (!isNodeCacheable(node)) {
    return layoutNode(node, available, options, passId, null);
  }

  const kbFrame =
    options.keyboardFrame && options.keyboardFrame.height > 0 ? options.keyboardFrame : null;
  const kbH = !kbFrame && options.keyboardHeight && options.keyboardHeight > 0 ? options.keyboardHeight : 0;
  const optMask = computeOptMask(options, kbFrame, kbH);
  const hasActiveKeyboard = kbFrame !== null || kbH > 0;

  const existing = crossFrameLayoutCache.get(node);
  if (existing) {
    if (isEntryValid(node, existing, passId)) {
      let hitX = 0;
      let hitY = 0;
      let hitResult: LayoutNode | null = null;
      let hitSlot: CrossFrameLayoutEntry | null = null;
      let hitSlotIndex = -1;

      if (slot0Matches(existing, available, options, optMask, kbFrame, kbH)) {
        hitX = existing.x0;
        hitY = existing.y0;
        hitResult = existing.result0;
        hitSlotIndex = 0;
      } else if (
        existing.result1 !== null &&
        (optMask & (OPT_MASK_HAS_THEME | OPT_MASK_HAS_KB_FRAME | OPT_MASK_HAS_KB_H)) === 0 &&
        existing.mv1 === textMeasurerVersion &&
        existing.aw1 === available.width &&
        existing.ah1 === available.height &&
        existing.optMask1 === optMask
      ) {
        hitX = existing.x1;
        hitY = existing.y1;
        hitResult = existing.result1;
        hitSlotIndex = 1;
      } else if (existing.extra) {
        const key = buildLayoutCacheKey(available, options);
        const entry = existing.extra.get(key);
        if (entry) {
          hitX = entry.x;
          hitY = entry.y;
          hitResult = entry.result;
          hitSlot = entry;
        }
      }

      if (
        hitResult &&
        !(
          (existing.flags & SNAP_FLAG_KEYBOARD_AVOIDING) !== 0 &&
          hasActiveKeyboard &&
          Math.abs(available.y - hitY) >= 1e-6
        )
      ) {
        const dx = available.x - hitX;
        const dy = available.y - hitY;
        const zeroShift = Math.abs(dx) < 1e-6 && Math.abs(dy) < 1e-6;
        if ((existing.flags & SNAP_FLAG_DYNAMIC_PRESENTATION) === 0) {
          if (zeroShift) {
            reusableLayoutNodes.add(hitResult);
            return hitResult;
          }
          const first = firstPlace.get(hitResult) ?? { result: hitResult, x: hitX, y: hitY };
          const totalDx = available.x - first.x;
          const totalDy = available.y - first.y;
          const incrementalOriginExact =
            first.result === hitResult ||
            ((dx | 0) === dx &&
              (dy | 0) === dy &&
              ((hitX - first.x) | 0) === hitX - first.x &&
              ((hitY - first.y) | 0) === hitY - first.y);
          const shifted = cloneLayoutShifted(first.result, totalDx, totalDy, true, {
            from: hitResult,
            dx,
            dy,
            exact: incrementalOriginExact,
          });
          firstPlace.set(shifted, first);
          // Re-anchor cached entry at the latest origin so subsequent frames at this origin
          // become 0-shift reference hits.
          if (hitSlotIndex === 0) {
            existing.x0 = available.x;
            existing.y0 = available.y;
            existing.result0 = shifted;
          } else if (hitSlotIndex === 1) {
            existing.x1 = available.x;
            existing.y1 = available.y;
            existing.result1 = shifted;
          } else if (hitSlot) {
            hitSlot.x = available.x;
            hitSlot.y = available.y;
            hitSlot.result = shifted;
          }
          return shifted;
        }
        return cloneLayoutShifted(hitResult, dx, dy);
      }
    } else {
      // Invalidated by in-place mutation: drop stale entries.
      existing.result0 = null;
      existing.result1 = null;
      existing.extra?.clear();
    }
  } else if (
    prevMatch &&
    prevMatch.result0 !== null &&
    (prevMatch.flags & SNAP_FLAG_DYNAMIC_PRESENTATION) === 0 &&
    slot0Matches(prevMatch, available, options, optMask, kbFrame, kbH) &&
    Math.abs(available.x - prevMatch.x0) < 1e-6 &&
    Math.abs(available.y - prevMatch.y0) < 1e-6 &&
    matchesPrevEntry(node, prevMatch, passId)
  ) {
    const hitResult = prevMatch.result0;
    reusableLayoutNodes.add(hitResult);
    passMatchedEntries?.set(node, prevMatch);
    if (prevMatch.lastMatchedNode === node) {
      // Seen the exact same object twice in a row: bind it into crossFrameLayoutCache so future frames skip structural compare.
      bindPrevEntryTree(node, prevMatch, passId);
    } else {
      prevMatch.lastMatchedNode = node;
    }
    return hitResult;
  }

  const result = layoutNode(node, available, options, passId, prevMatch);

  const nodeCache = crossFrameLayoutCache.get(node);
  if (!nodeCache) {
    const entry = createTrackingEntry(node, passId);
    const cachedResult =
      (entry.flags & SNAP_FLAG_DYNAMIC_PRESENTATION) !== 0
        ? cloneLayoutShifted(result, 0, 0)
        : result;
    if ((entry.flags & SNAP_FLAG_DYNAMIC_PRESENTATION) === 0) {
      immutableLayoutNodes.add(result);
    }
    entry.mv0 = textMeasurerVersion;
    entry.aw0 = available.width;
    entry.ah0 = available.height;
    entry.optMask0 = optMask;
    entry.themeCs0 = options.theme?.colorScheme;
    entry.themeDt0 = options.theme?.dynamicTypeScale;
    entry.kbH0 = kbH;
    entry.kbFrame0 = kbFrame ? { ...kbFrame } : undefined;
    entry.x0 = available.x;
    entry.y0 = available.y;
    entry.result0 = cachedResult;
    crossFrameLayoutCache.set(node, entry);
  } else {
    if (nodeCache.lastValidatedPassId !== passId) {
      populateEntryMetadata(nodeCache, node, passId);
    }
    const cachedResult =
      (nodeCache.flags & SNAP_FLAG_DYNAMIC_PRESENTATION) !== 0
        ? cloneLayoutShifted(result, 0, 0)
        : result;
    if ((nodeCache.flags & SNAP_FLAG_DYNAMIC_PRESENTATION) === 0) {
      immutableLayoutNodes.add(result);
    }
    if (
      nodeCache.result0 === null ||
      slot0Matches(nodeCache, available, options, optMask, kbFrame, kbH)
    ) {
      nodeCache.mv0 = textMeasurerVersion;
      nodeCache.aw0 = available.width;
      nodeCache.ah0 = available.height;
      nodeCache.optMask0 = optMask;
      nodeCache.themeCs0 = options.theme?.colorScheme;
      nodeCache.themeDt0 = options.theme?.dynamicTypeScale;
      nodeCache.kbH0 = kbH;
      nodeCache.kbFrame0 = kbFrame ? { ...kbFrame } : undefined;
      nodeCache.x0 = available.x;
      nodeCache.y0 = available.y;
      nodeCache.result0 = cachedResult;
    } else if (
      (optMask & (OPT_MASK_HAS_THEME | OPT_MASK_HAS_KB_FRAME | OPT_MASK_HAS_KB_H)) === 0 &&
      (nodeCache.result1 === null ||
        (nodeCache.mv1 === textMeasurerVersion &&
          nodeCache.aw1 === available.width &&
          nodeCache.ah1 === available.height &&
          nodeCache.optMask1 === optMask))
    ) {
      nodeCache.mv1 = textMeasurerVersion;
      nodeCache.aw1 = available.width;
      nodeCache.ah1 = available.height;
      nodeCache.optMask1 = optMask;
      nodeCache.x1 = available.x;
      nodeCache.y1 = available.y;
      nodeCache.result1 = cachedResult;
    } else {
      const key = buildLayoutCacheKey(available, options);
      if (!nodeCache.extra) {
        nodeCache.extra = new Map();
      } else if (nodeCache.extra.size >= CROSS_FRAME_EXTRA_ENTRY_LIMIT && !nodeCache.extra.has(key)) {
        const oldestKey = nodeCache.extra.keys().next().value;
        if (oldestKey !== undefined) {
          nodeCache.extra.delete(oldestKey);
        }
      }
      nodeCache.extra.set(key, { x: available.x, y: available.y, result: cachedResult });
    }
  }
  return result;
}

export function computeLayout(
  node: SceneNodeInput,
  available: Rect = { x: 0, y: 0, width: resolveDevicePreset().width, height: resolveDevicePreset().height },
  options: ComputeLayoutOptions = {}
): LayoutNode {
  layoutPassCounter++;
  const passId = layoutPassCounter;
  let prevRootMatch: CrossFrameNodeCache | null = null;
  for (let i = 0; i < recentRootLayouts.length; i++) {
    const rec = recentRootLayouts[i]!;
    if (rec.input.type === node.type && rec.input.testID === node.testID) {
      prevRootMatch = rec.entry;
      break;
    }
  }
  const prevPassMap = passMatchedEntries;
  passMatchedEntries = new Map();
  let result: LayoutNode;
  try {
    result = layoutCached(passId, node, available, options, prevRootMatch);
    const rootEntry = passMatchedEntries.get(node) ?? crossFrameLayoutCache.get(node);
    if (rootEntry) {
      let replaced = false;
      for (let i = 0; i < recentRootLayouts.length; i++) {
        if (
          recentRootLayouts[i]!.input.type === node.type &&
          recentRootLayouts[i]!.input.testID === node.testID
        ) {
          recentRootLayouts[i] = { input: rootEntry.inputRef, entry: rootEntry };
          replaced = true;
          break;
        }
      }
      if (!replaced) {
        if (recentRootLayouts.length >= 2) recentRootLayouts.shift();
        recentRootLayouts.push({ input: rootEntry.inputRef, entry: rootEntry });
      }
    }
  } finally {
    passMatchedEntries = prevPassMap;
  }
  return result;
}

function layoutNode(
  node: SceneNodeInput,
  available: Rect,
  options: ComputeLayoutOptions,
  passId: number,
  prevMatch: CrossFrameNodeCache | null = null
): LayoutNode {
  const stretchCrossAxis = options.stretchCrossAxis ?? true;
  const activeTheme: ThemeEnvironment | undefined =
    node.theme || options.theme
      ? normalizeThemeEnvironment({
          colorScheme: node.theme?.colorScheme ?? options.theme?.colorScheme,
          dynamicTypeScale: node.theme?.dynamicTypeScale ?? options.theme?.dynamicTypeScale,
        })
      : undefined;
  const style = applyThemeToStyle(node, node.style ?? {}, activeTheme);
  const border = options.borderBox ? style.borderWidth ?? 0 : 0;
  const padTop = (style.paddingTop ?? style.paddingVertical ?? style.padding ?? 0) + border;
  let padBottom = (style.paddingBottom ?? style.paddingVertical ?? style.padding ?? 0) + border;
  const padLeft = (style.paddingLeft ?? style.paddingHorizontal ?? style.padding ?? 0) + border;
  const padRight = (style.paddingRight ?? style.paddingHorizontal ?? style.padding ?? 0) + border;

  const resolvedW = resolveDimension(style.width, available.width);
  const resolvedH = resolveDimension(style.height, available.height);
  let width = resolvedW ?? available.width;
  let height: number | null = resolvedH ?? null;

  // Automatic KeyboardAvoidingView layout avoidance (padding / height / position)
  let keyboardPositionShiftY = 0;
  const kbdCfg = node.props?.keyboardAvoiding;
  if (kbdCfg && kbdCfg.enabled !== false) {
    const kbFrame: Rect | null =
      options.keyboardFrame && options.keyboardFrame.height > 0
        ? options.keyboardFrame
        : options.keyboardHeight && options.keyboardHeight > 0
          ? {
              x: 0,
              y: Math.max(0, available.y + available.height - options.keyboardHeight),
              width: available.width,
              height: options.keyboardHeight,
            }
          : null;
    if (kbFrame) {
      const kbdOffset =
        typeof kbdCfg.keyboardVerticalOffset === 'number' &&
        Number.isFinite(kbdCfg.keyboardVerticalOffset)
          ? kbdCfg.keyboardVerticalOffset
          : 0;
      const baseNodeH = resolvedH ?? available.height;
      const nodeBottomY = available.y + baseNodeH;
      const kbdAvoidance = Math.max(0, nodeBottomY - (kbFrame.y - kbdOffset));
      if (kbdAvoidance > 0) {
        const behavior = kbdCfg.behavior ?? 'padding';
        if (behavior === 'padding') {
          padBottom += kbdAvoidance;
        } else if (behavior === 'height') {
          height = Math.max(0, baseNodeH - kbdAvoidance);
        } else if (behavior === 'position') {
          keyboardPositionShiftY = -kbdAvoidance;
        }
      }
    }
  }

  if (node.type === 'Text' || node.type === 'TextInput') {
    const innerMax = Math.max(0, width - padLeft - padRight);
    const preferPlaceholder =
      node.type === 'TextInput' &&
      Boolean((style as Record<string, unknown>).__preferPlaceholder) &&
      Boolean(node.placeholder);
    const displayText = preferPlaceholder
      ? (node.placeholder ?? '')
      : node.text && node.text.length > 0
        ? node.text
        : (node.placeholder ?? '');
    const metrics = measureText(displayText, style, innerMax);
    if (style.width == null && style.alignSelf !== 'stretch' && style.flex == null) {
      width = Math.min(available.width, metrics.width + padLeft + padRight);
    }
    const neededHeight = metrics.height + padTop + padBottom;
    if (height == null) {
      height = neededHeight;
    } else if (
      node.type === 'Text' &&
      node.allowFontScaling !== false &&
      activeTheme &&
      activeTheme.dynamicTypeScale > 1 &&
      neededHeight > height
    ) {
      height = neededHeight;
    }
  }

  const direction = style.flexDirection ?? 'column';
  const gap = style.gap ?? 0;
  const allChildren = node.children && node.children.length > 0 ? node.children : EMPTY_SCENE_CHILDREN;
  let hasAbsChildren = false;
  for (let i = 0; i < allChildren.length; i++) {
    if (allChildren[i]!.style?.position === 'absolute') {
      hasAbsChildren = true;
      break;
    }
  }
  const flowChildren = hasAbsChildren
    ? allChildren.filter((c) => c.style?.position !== 'absolute')
    : allChildren;
  const absChildren = hasAbsChildren
    ? allChildren.filter((c) => c.style?.position === 'absolute')
    : EMPTY_SCENE_CHILDREN;

  const innerX = available.x + padLeft;
  const innerY = available.y + padTop;
  let innerWidth = Math.max(0, width - padLeft - padRight);
  const innerHeight =
    height != null
      ? Math.max(0, height - padTop - padBottom)
      : Math.max(0, available.height - padTop - padBottom);

  const laidOutFlow: LayoutNode[] = [];
  const isGrid =
    style.display === 'grid' ||
    style.gridTemplateColumns != null ||
    style.gridTemplateRows != null;

  if (flowChildren.length === 0 && !isGrid) {
    if (direction === 'row') {
      const isHugWidth = style.width == null && (style.flex ?? 0) === 0 && !stretchCrossAxis;
      if (isHugWidth) {
        innerWidth = 0;
        width = padLeft + padRight;
      }
      if (height == null) {
        height = padTop + padBottom;
      }
    } else {
      if (
        options.borderBox &&
        !stretchCrossAxis &&
        style.width == null &&
        (style.flex ?? 0) === 0 &&
        node.type === 'View' &&
        !node.svgPath &&
        !node.vectorDrawList
      ) {
        innerWidth = 0;
        width = padLeft + padRight;
      }
      if (height == null) {
        height = padTop + padBottom;
      }
    }
  } else if (isGrid) {
    const colGap = finiteNonNeg(style.gridColumnGap ?? style.gap, 0);
    const rowGap = finiteNonNeg(style.gridRowGap ?? style.gap, 0);
    const colTracks = parseGridTrackTemplate(style.gridTemplateColumns, innerWidth, colGap);
    const colCount = Math.max(1, colTracks.length);

    // Occupancy-based auto-placement with gridColumnSpan & gridRowSpan
    const occupied: boolean[][] = [];
    const ensureRow = (r: number) => {
      while (occupied.length <= r) {
        occupied.push(new Array<boolean>(colCount).fill(false));
      }
    };
    const canPlace = (r: number, c: number, rowSpan: number, colSpan: number): boolean => {
      if (c + colSpan > colCount) return false;
      for (let rr = r; rr < r + rowSpan; rr++) {
        ensureRow(rr);
        for (let cc = c; cc < c + colSpan; cc++) {
          if (occupied[rr]![cc]) return false;
        }
      }
      return true;
    };
    const markOccupied = (r: number, c: number, rowSpan: number, colSpan: number) => {
      for (let rr = r; rr < r + rowSpan; rr++) {
        ensureRow(rr);
        for (let cc = c; cc < c + colSpan; cc++) {
          occupied[rr]![cc] = true;
        }
      }
    };

    interface GridPlacement {
      child: SceneNodeInput;
      row: number;
      col: number;
      rowSpan: number;
      colSpan: number;
    }

    const placements: GridPlacement[] = [];
    let maxRowEnd = 0;

    for (const child of flowChildren) {
      const rawColSpan = finiteOr(child.style?.gridColumnSpan, 1);
      const colSpan = Math.min(colCount, Math.max(1, Math.floor(rawColSpan)));
      const rawRowSpan = finiteOr(child.style?.gridRowSpan, 1);
      const rowSpan = Math.min(64, Math.max(1, Math.floor(rawRowSpan)));

      let placedRow = 0;
      let placedCol = 0;
      let found = false;
      for (let r = 0; !found; r++) {
        for (let c = 0; c <= colCount - colSpan; c++) {
          if (canPlace(r, c, rowSpan, colSpan)) {
            placedRow = r;
            placedCol = c;
            found = true;
            break;
          }
        }
      }
      markOccupied(placedRow, placedCol, rowSpan, colSpan);
      maxRowEnd = Math.max(maxRowEnd, placedRow + rowSpan);
      placements.push({ child, row: placedRow, col: placedCol, rowSpan, colSpan });
    }

    // Resolve column widths (pre-measure auto columns if present)
    const hasAutoCol = colTracks.some(
      (t) => t.kind === 'auto' || (t.kind === 'minmax' && t.max.kind === 'auto')
    );
    const autoColSizes = new Array<number>(colCount).fill(0);
    const autoColMeasured: Array<LayoutNode | null> = placements.map(() => null);
    if (hasAutoCol) {
      placements.forEach((p, idx) => {
        if (p.colSpan === 1) {
          const measured = layoutCached(
            passId,
            p.child,
            { x: 0, y: 0, width: innerWidth, height: innerHeight },
            { stretchCrossAxis: false, theme: activeTheme, borderBox: options.borderBox, keyboardFrame: options.keyboardFrame, keyboardHeight: options.keyboardHeight }
          );
          autoColMeasured[idx] = measured;
          autoColSizes[p.col] = Math.max(autoColSizes[p.col]!, finiteNonNeg(measured.modelRect.width));
        }
      });
    }
    const colWidths = resolveGridTrackSizes(colTracks, innerWidth, colGap, autoColSizes);

    // Precompute column X offsets
    const colOffsets: number[] = [];
    let accX = innerX;
    for (let c = 0; c < colCount; c++) {
      colOffsets.push(accX);
      accX += colWidths[c]! + colGap;
    }

    const explicitRowTracks =
      style.gridTemplateRows != null
        ? parseGridTrackTemplate(style.gridTemplateRows, innerHeight, rowGap)
        : [];
    const totalRows = Math.max(explicitRowTracks.length, maxRowEnd);
    const rowTracks: GridTrackSpec[] = Array.from({ length: totalRows }, (_, r) =>
      r < explicitRowTracks.length ? explicitRowTracks[r]! : { kind: 'auto' }
    );

    const gridAlignRaw = style.gridAlignItems ?? style.alignItems ?? 'stretch';
    const gridAlign: 'flex-start' | 'center' | 'flex-end' | 'stretch' =
      gridAlignRaw === 'start'
        ? 'flex-start'
        : gridAlignRaw === 'end'
          ? 'flex-end'
          : gridAlignRaw;

    // Pre-measure intrinsic heights for auto/implicit rows
    const autoRowSizes = new Array<number>(totalRows).fill(0);
    const spannedWidth = (col: number, colSpan: number): number => {
      let w = 0;
      for (let c = col; c < col + colSpan; c++) {
        w += colWidths[c] ?? 0;
      }
      return w + colGap * Math.max(0, colSpan - 1);
    };

    const preMeasuredGrid = placements.map((p, idx) => {
      const cellW = spannedWidth(p.col, p.colSpan);
      const autoMeasured = autoColMeasured[idx];
      const measured =
        autoMeasured && cellW === innerWidth && gridAlign !== 'stretch'
          ? autoMeasured
          : layoutCached(
              passId,
              p.child,
              { x: 0, y: 0, width: cellW, height: innerHeight },
              { stretchCrossAxis: gridAlign === 'stretch', theme: activeTheme, borderBox: options.borderBox, keyboardFrame: options.keyboardFrame, keyboardHeight: options.keyboardHeight }
            );
      if (p.rowSpan === 1) {
        autoRowSizes[p.row] = Math.max(autoRowSizes[p.row]!, finiteNonNeg(measured.modelRect.height));
      }
      return measured;
    });

    // Ensure multi-row spanning items have sufficient combined row height
    placements.forEach((p, idx) => {
      if (p.rowSpan > 1) {
        let currentSum = rowGap * (p.rowSpan - 1);
        for (let r = p.row; r < p.row + p.rowSpan; r++) {
          currentSum += autoRowSizes[r] ?? 0;
        }
        const needed = finiteNonNeg(preMeasuredGrid[idx]!.modelRect.height);
        if (needed > currentSum) {
          const extra = (needed - currentSum) / p.rowSpan;
          for (let r = p.row; r < p.row + p.rowSpan; r++) {
            autoRowSizes[r] = (autoRowSizes[r] ?? 0) + extra;
          }
        }
      }
    });

    const rowHeights =
      totalRows > 0
        ? resolveGridTrackSizes(rowTracks, innerHeight, rowGap, autoRowSizes)
        : [];

    const rowOffsets: number[] = [];
    let accY = innerY - (node.scrollOffset ?? 0);
    for (let r = 0; r < totalRows; r++) {
      rowOffsets.push(accY);
      accY += rowHeights[r]! + rowGap;
    }

    const spannedHeight = (row: number, rowSpan: number): number => {
      let h = 0;
      for (let r = row; r < row + rowSpan; r++) {
        h += rowHeights[r] ?? 0;
      }
      return h + rowGap * Math.max(0, rowSpan - 1);
    };

    placements.forEach((p, idx) => {
      const cellX = colOffsets[p.col] ?? innerX;
      const cellY = rowOffsets[p.row] ?? innerY;
      const cellW = spannedWidth(p.col, p.colSpan);
      const cellH = spannedHeight(p.row, p.rowSpan);
      const childAlign =
        p.child.style?.alignSelf && p.child.style.alignSelf !== 'auto'
          ? p.child.style.alignSelf
          : gridAlign;

      let laid: LayoutNode;
      if (cellH === innerHeight && (childAlign === 'stretch') === (gridAlign === 'stretch')) {
        // Same constraints as the pre-measure pass: reuse it instead of laying out again.
        laid = shiftLayoutNode(
          preMeasuredGrid[idx]!,
          cellX - preMeasuredGrid[idx]!.modelRect.x,
          cellY - preMeasuredGrid[idx]!.modelRect.y
        );
      } else {
        laid = layoutCached(
          passId,
          p.child,
          {
            x: cellX,
            y: cellY,
            width: cellW,
            height: cellH,
          },
          { stretchCrossAxis: childAlign === 'stretch', theme: activeTheme, borderBox: options.borderBox, keyboardFrame: options.keyboardFrame, keyboardHeight: options.keyboardHeight }
        );
      }

      if (childAlign === 'stretch' && p.child.style?.height == null && laid.modelRect.height !== cellH) {
        laid = withModelHeight(laid, cellH);
      } else if (childAlign === 'center') {
        const dy = (cellH - laid.modelRect.height) / 2;
        laid = shiftLayoutNode(laid, 0, dy);
      } else if (childAlign === 'flex-end') {
        const dy = cellH - laid.modelRect.height;
        laid = shiftLayoutNode(laid, 0, dy);
      }

      laidOutFlow.push(laid);
    });

    if (height == null) {
      const totalRowH =
        rowHeights.reduce((sum, h) => sum + h, 0) + rowGap * Math.max(0, totalRows - 1);
      height = totalRowH + padTop + padBottom;
    }
  } else if (direction === 'row') {
    const isHugWidth = style.width == null && (style.flex ?? 0) === 0 && !stretchCrossAxis;
    const fcLen = flowChildren.length;
    const totalGap = gap * Math.max(0, fcLen - 1);
    let totalFlex = 0;
    let fixedWidth = 0;
    // Yoga sizes a row by its children's margin boxes.
    for (let i = 0; i < fcLen; i++) {
      const cs = flowChildren[i]!.style;
      if (cs) {
        const fl = cs.flex ?? 0;
        if (fl > 0) totalFlex += fl;
        fixedWidth +=
          (cs.marginLeft ?? cs.marginHorizontal ?? cs.margin ?? 0) +
          (cs.marginRight ?? cs.marginHorizontal ?? cs.margin ?? 0);
      }
    }
    const rowOptsFalse: ComputeLayoutOptions = {
      stretchCrossAxis: false,
      theme: activeTheme,
      borderBox: options.borderBox,
      keyboardFrame: options.keyboardFrame,
      keyboardHeight: options.keyboardHeight,
    };
    const justify = style.justifyContent ?? 'flex-start';
    const canPrePlace = !isHugWidth && justify === 'flex-start';
    let preCursorX = innerX;
    let seenRowFlex = false;
    const preMeasured = new Array<LayoutNode | null>(fcLen);
    const preMeasureWidths = new Array<number>(fcLen);
    const prevChildEntries = !hasAbsChildren ? prevMatch?.childEntries ?? null : null;
    for (let i = 0; i < fcLen; i++) {
      const child = flowChildren[i]!;
      const cs = child.style;
      if ((cs?.flex ?? 0) > 0) {
        seenRowFlex = true;
        preMeasured[i] = null;
        preMeasureWidths[i] = innerWidth;
        continue;
      }
      if (isHugWidth && child.type === 'Text' && cs?.width == null) {
        const fontSize = cs?.fontSize ?? 16;
        const textStyle: NodeStyle = {
          ...cs,
          letterSpacing: cs?.letterSpacing ?? (fontSize === 16 ? -0.31 : undefined),
          maxLines: cs?.maxLines ?? 1,
        };
        const measured = layoutNode(
          { ...child, style: textStyle },
          { x: 0, y: 0, width: 1000, height: 1000 },
          rowOptsFalse,
          passId
        );
        const exactW = measured.modelRect.width;
        const exactH = measured.modelRect.height;
        measured.modelRect.width = exactW;
        measured.modelRect.height = exactH;
        measured.presentationRect = { ...measured.modelRect, width: exactW + 6 };
        fixedWidth += exactW;
        preMeasured[i] = measured;
        preMeasureWidths[i] = 1000;
        continue;
      }
      const explicitNumW =
        cs &&
        typeof cs.width === 'number' &&
        Number.isFinite(cs.width) &&
        cs.minWidth == null &&
        cs.maxWidth == null
          ? cs.width
          : innerWidth;
      const measured = layoutCached(
        passId,
        child,
        {
          x: canPrePlace && !seenRowFlex ? preCursorX : 0,
          y: canPrePlace && !seenRowFlex ? innerY : 0,
          width: explicitNumW,
          height: innerHeight,
        },
        rowOptsFalse,
        prevChildEntries && i < prevChildEntries.length ? prevChildEntries[i]! : null
      );
      fixedWidth += measured.modelRect.width;
      if (canPrePlace && !seenRowFlex) {
        preCursorX += measured.modelRect.width + gap;
      }
      preMeasured[i] = measured;
      preMeasureWidths[i] = explicitNumW;
    }

    if (isHugWidth && totalFlex === 0) {
      innerWidth = fixedWidth + totalGap;
      width = innerWidth + padLeft + padRight;
    }

    const remainingWidth = Math.max(0, innerWidth - fixedWidth - totalGap);
    const contentW =
      (totalFlex > 0 ? innerWidth - totalGap : fixedWidth) + totalGap;
    const freeW = Math.max(0, innerWidth - contentW);

    let cursorX = innerX;
    let extraGap = 0;
    if (justify === 'center') cursorX = innerX + freeW / 2;
    else if (justify === 'flex-end') cursorX = innerX + freeW;
    else if (justify === 'space-between' && fcLen > 1) {
      extraGap = freeW / (fcLen - 1);
    } else if (justify === 'space-around' && fcLen > 0) {
      extraGap = freeW / fcLen;
      cursorX = innerX + extraGap / 2;
    } else if (justify === 'space-evenly' && fcLen > 0) {
      extraGap = freeW / (fcLen + 1);
      cursorX = innerX + extraGap;
    }

    const rowFlexOpts: ComputeLayoutOptions =
      (style.alignItems ?? 'stretch') === 'stretch'
        ? {
            stretchCrossAxis: true,
            theme: activeTheme,
            borderBox: options.borderBox,
            keyboardFrame: options.keyboardFrame,
            keyboardHeight: options.keyboardHeight,
          }
        : rowOptsFalse;

    let maxChildHeight = 0;

    for (let idx = 0; idx < fcLen; idx++) {
      const child = flowChildren[idx]!;
      const cs = child.style;
      const flex = cs?.flex ?? 0;
      let laid: LayoutNode;
      if (flex > 0) {
        const childW = (remainingWidth * flex) / totalFlex;
        laid = layoutCached(
          passId,
          child,
          {
            x: cursorX,
            y: innerY,
            width: childW,
            // A non-numeric height (e.g. '50%') is resolved by the child against this box.
            height: typeof cs?.height === 'number' ? cs.height : innerHeight,
          },
          rowFlexOpts,
          prevChildEntries && idx < prevChildEntries.length ? prevChildEntries[idx]! : null
        );
      } else if (isHugWidth && child.type === 'Text' && cs?.width == null) {
        const pre = preMeasured[idx]!;
        laid = shiftLayoutNode(pre, cursorX - pre.modelRect.x, innerY - pre.modelRect.y);
      } else {
        const isPctW = typeof cs?.width === 'string' && cs.width.trim().endsWith('%');
        const pre = preMeasured[idx]!;
        const childW = isPctW ? innerWidth : pre.modelRect.width;
        if (
          childW === preMeasureWidths[idx] ||
          (!isPctW &&
            cs?.minWidth == null &&
            cs?.maxWidth == null &&
            (!hasAnyPctWidthLayout || !layoutHasPctWidth.has(pre)))
        ) {
          // Constraints that affect child geometry did not change since Pass 1:
          // reuse `pre` directly via shift instead of re-laying out the subtree.
          laid = shiftLayoutNode(pre, cursorX - pre.modelRect.x, innerY - pre.modelRect.y);
        } else {
          laid = layoutCached(
            passId,
            child,
            {
              x: cursorX,
              y: innerY,
              width: childW,
              height: innerHeight,
            },
            rowOptsFalse
          );
        }
      }
      laidOutFlow.push(laid);
      cursorX += laid.modelRect.width + gap + extraGap;
      maxChildHeight = Math.max(
        maxChildHeight,
        (cs?.marginTop ?? cs?.marginVertical ?? cs?.margin ?? 0) +
          laid.modelRect.height +
          (cs?.marginBottom ?? cs?.marginVertical ?? cs?.margin ?? 0)
      );
    }

    if (height == null) {
      height = maxChildHeight + padTop + padBottom;
    }
    const finalInnerH = Math.max(0, height - padTop - padBottom);
    const align = style.alignItems ?? 'stretch';
    if (align === 'center' || align === 'flex-end') {
      for (let i = 0; i < laidOutFlow.length; i++) {
        const laid = laidOutFlow[i]!;
        const childAlign =
          laid.style?.alignSelf && laid.style.alignSelf !== 'auto'
            ? laid.style.alignSelf
            : align;
        let targetY = innerY;
        if (childAlign === 'center') {
          targetY = innerY + (finalInnerH - laid.modelRect.height) / 2;
        } else if (childAlign === 'flex-end') {
          targetY = innerY + (finalInnerH - laid.modelRect.height);
        }
        laidOutFlow[i] = shiftLayoutNode(laid, 0, targetY - laid.modelRect.y);
      }
    }
  } else {
    const align = style.alignItems ?? 'stretch';
    const childStretch = stretchCrossAxis && align === 'stretch';
    const fcLen = flowChildren.length;
    const totalGap = gap * Math.max(0, fcLen - 1);
    let totalFlex = 0;
    for (let i = 0; i < fcLen; i++) {
      const fl = flowChildren[i]!.style?.flex ?? 0;
      if (fl > 0) totalFlex += fl;
    }

    const colOpts: ComputeLayoutOptions = {
      stretchCrossAxis: childStretch,
      theme: activeTheme,
      borderBox: options.borderBox,
      keyboardFrame: options.keyboardFrame,
      keyboardHeight: options.keyboardHeight,
    };

    const prevChildEntries = !hasAbsChildren ? prevMatch?.childEntries ?? null : null;
    let contentH = totalGap;
    let hasCustomAlignSelf = false;
    if (totalFlex === 0) {
      let cursorY = innerY - (node.scrollOffset ?? 0);
      for (let i = 0; i < fcLen; i++) {
        const child = flowChildren[i]!;
        const laid = layoutCached(
          passId,
          child,
          {
            x: innerX,
            y: cursorY,
            width: innerWidth,
            height: innerHeight,
          },
          colOpts,
          prevChildEntries && i < prevChildEntries.length ? prevChildEntries[i]! : null
        );
        const as = laid.style?.alignSelf;
        if (as && as !== 'auto') hasCustomAlignSelf = true;
        laidOutFlow.push(laid);
        const h = laid.modelRect.height;
        contentH += h;
        cursorY += h + gap;
      }
    } else {
      const flexBasisY = (cs: NodeStyle | undefined): number => {
        if (!options.borderBox || !cs) return 0;
        const b = 2 * (cs.borderWidth ?? 0);
        const pt = cs.paddingTop ?? cs.paddingVertical ?? cs.padding ?? 0;
        const pb = cs.paddingBottom ?? cs.paddingVertical ?? cs.padding ?? 0;
        return b + pt + pb;
      };

      let fixedHeight = 0;
      let preCursorY = innerY - (node.scrollOffset ?? 0);
      let seenFlexChild = false;
      const preMeasured = new Array<LayoutNode | null>(fcLen);
      for (let i = 0; i < fcLen; i++) {
        const child = flowChildren[i]!;
        if ((child.style?.flex ?? 0) > 0) {
          fixedHeight += flexBasisY(child.style);
          seenFlexChild = true;
          preMeasured[i] = null;
          continue;
        }
        const measured = layoutCached(
          passId,
          child,
          {
            x: innerX,
            y: seenFlexChild ? 0 : preCursorY,
            width: innerWidth,
            height: innerHeight,
          },
          colOpts
        );
        fixedHeight += measured.modelRect.height;
        if (!seenFlexChild) {
          preCursorY += measured.modelRect.height + gap;
        }
        preMeasured[i] = measured;
      }

      const remainingHeight = Math.max(0, innerHeight - fixedHeight - totalGap);
      let cursorY = innerY - (node.scrollOffset ?? 0);

      for (let idx = 0; idx < fcLen; idx++) {
        const child = flowChildren[idx]!;
        const flex = child.style?.flex ?? 0;
        const childH =
          flex > 0
            ? flexBasisY(child.style) + (remainingHeight * flex) / totalFlex
            : preMeasured[idx]!.modelRect.height;
        // A non-numeric width (e.g. '50%') is resolved by the child against the box it is given.
        const ownW = child.style?.width;
        const childW =
          typeof ownW === 'number'
            ? ownW
            : ownW != null || childStretch || flex > 0
              ? innerWidth
              : preMeasured[idx]!.modelRect.width;

        let laid: LayoutNode;
        if (flex > 0) {
          laid = layoutCached(
            passId,
            child,
            {
              x: innerX,
              y: cursorY,
              width: childW,
              height: childH,
            },
            colOpts
          );
          // Ensure proportional flex height is honored when child has no explicit height
          if (child.style?.height == null && Math.abs(laid.modelRect.height - childH) > 0.5) {
            laid = withModelHeight(laid, childH);
          }
        } else {
          const pre = preMeasured[idx]!;
          laid = shiftLayoutNode(pre, innerX - pre.modelRect.x, cursorY - pre.modelRect.y);
        }

        const as = laid.style?.alignSelf;
        if (as && as !== 'auto') hasCustomAlignSelf = true;
        laidOutFlow.push(laid);
        const h = laid.modelRect.height;
        contentH += h;
        cursorY += h + gap;
      }
    }

    // Shrink-to-fit width for non-stretched column containers without explicit width (Yoga: the
    // widest child margin box; an empty view is only its padding and border). A Text keeps its
    // measured paragraph: nested Text children are inline runs of it.
    if (!stretchCrossAxis && style.width == null && laidOutFlow.length > 0 && node.type !== 'Text') {
      let maxChildW = 0;
      for (let i = 0; i < laidOutFlow.length; i++) {
        const c = laidOutFlow[i]!;
        const cs = c.style;
        const mx = cs
          ? (cs.marginLeft ?? cs.marginHorizontal ?? cs.margin ?? 0) +
            (cs.marginRight ?? cs.marginHorizontal ?? cs.margin ?? 0)
          : 0;
        const w = c.modelRect.width + mx;
        if (w > maxChildW) maxChildW = w;
      }
      if (maxChildW > 0) {
        innerWidth = maxChildW;
        width = maxChildW + padLeft + padRight;
      }
    } else if (
      options.borderBox &&
      !stretchCrossAxis &&
      style.width == null &&
      (style.flex ?? 0) === 0 &&
      node.type === 'View' &&
      flowChildren.length === 0 &&
      !node.svgPath &&
      !node.vectorDrawList
    ) {
      innerWidth = 0;
      width = padLeft + padRight;
    }

    if (height == null) {
      height = contentH + padTop + padBottom;
    }

    const finalInnerH = Math.max(0, height - padTop - padBottom);
    const freeH = Math.max(0, finalInnerH - contentH);
    const justify = style.justifyContent ?? 'flex-start';

    let yOffset = 0;
    let extraGap = 0;
    if (justify === 'center') yOffset = freeH / 2;
    else if (justify === 'flex-end') yOffset = freeH;
    else if (justify === 'space-between' && laidOutFlow.length > 1) {
      extraGap = freeH / (laidOutFlow.length - 1);
    } else if (justify === 'space-around' && laidOutFlow.length > 0) {
      extraGap = freeH / laidOutFlow.length;
      yOffset = extraGap / 2;
    } else if (justify === 'space-evenly' && laidOutFlow.length > 0) {
      extraGap = freeH / (laidOutFlow.length + 1);
      yOffset = extraGap;
    }

    if (yOffset !== 0 || extraGap !== 0 || align === 'center' || align === 'flex-end' || hasCustomAlignSelf) {
      for (let idx = 0; idx < laidOutFlow.length; idx++) {
        const laid = laidOutFlow[idx]!;
        const childAlign =
          laid.style?.alignSelf && laid.style.alignSelf !== 'auto'
            ? laid.style.alignSelf
            : align;
        let targetX = innerX;
        if (childAlign === 'center') {
          targetX = innerX + (innerWidth - laid.modelRect.width) / 2;
        } else if (childAlign === 'flex-end') {
          targetX = innerX + (innerWidth - laid.modelRect.width);
        }
        const dy = yOffset + idx * extraGap;
        laidOutFlow[idx] = shiftLayoutNode(laid, targetX - laid.modelRect.x, dy);
      }
    }
  }

  if (typeof style.maxWidth === 'number') width = Math.min(width, style.maxWidth);
  if (typeof style.minWidth === 'number') width = Math.max(width, style.minWidth);
  if (height != null && typeof style.maxHeight === 'number') height = Math.min(height, style.maxHeight);
  if (height != null && typeof style.minHeight === 'number') height = Math.max(height, style.minHeight);
  const finalH = height ?? 0;

  // Layout position: 'absolute' children relative to this container's border box
  let laidOutChildren: LayoutNode[];
  if (!hasAbsChildren) {
    laidOutChildren = laidOutFlow;
  } else {
    const laidOutAbs: LayoutNode[] = absChildren.map((child) => {
      const cs: NodeStyle = child.style ?? {};
      // Percentages resolve against this container; the child re-resolves its own style
      // against the box it is handed, so a string size gets the container size as that box.
      const ownW = resolveDimension(cs.width, width);
      const ownH = resolveDimension(cs.height, finalH);
      const absW = ownW ?? (cs.left != null && cs.right != null ? Math.max(0, width - cs.left - cs.right) : width);
      const absH = ownH ?? (cs.top != null && cs.bottom != null ? Math.max(0, finalH - cs.top - cs.bottom) : finalH);
      const availW = typeof cs.width === 'string' ? width : absW;
      const availH = typeof cs.height === 'string' ? finalH : absH;
      const rightAnchoredHug = cs.left == null && cs.right != null && cs.width == null;
      const bottomAnchoredHug = cs.top == null && cs.bottom != null && cs.height == null;
      const absX =
        available.x +
        (cs.left != null ? cs.left : cs.right != null && !rightAnchoredHug ? width - absW - cs.right : 0);
      const absY =
        available.y +
        (cs.top != null ? cs.top : cs.bottom != null && !bottomAnchoredHug ? finalH - absH - cs.bottom : 0);
      let laid = layoutCached(
        passId,
        child,
        { x: absX, y: absY, width: availW, height: availH },
        { stretchCrossAxis: false, theme: activeTheme, borderBox: options.borderBox, keyboardFrame: options.keyboardFrame, keyboardHeight: options.keyboardHeight }
      );
      const shiftX = rightAnchoredHug
        ? available.x + width - laid.modelRect.width - cs.right! - laid.modelRect.x
        : 0;
      const shiftY = bottomAnchoredHug
        ? available.y + finalH - laid.modelRect.height - cs.bottom! - laid.modelRect.y
        : 0;
      if (shiftX !== 0 || shiftY !== 0) {
        laid = shiftLayoutNode(laid, shiftX, shiftY);
      }
      return laid;
    });

    // Preserve original child z-order
    let flowIdx = 0;
    let absIdx = 0;
    laidOutChildren = allChildren.map((c) =>
      c.style?.position === 'absolute' ? laidOutAbs[absIdx++]! : laidOutFlow[flowIdx++]!
    );
  }

  if (keyboardPositionShiftY !== 0) {
    for (let i = 0; i < laidOutChildren.length; i++) {
      laidOutChildren[i] = shiftLayoutNode(laidOutChildren[i]!, 0, keyboardPositionShiftY);
    }
  }

  const modelRect: Rect = {
    x: Math.round(available.x * 100) / 100,
    y: Math.round(available.y * 100) / 100,
    width: Math.round(width * 100) / 100,
    height: Math.round(finalH * 100) / 100,
  };

  let scrollMetrics: ScrollMetrics | undefined;
  if (node.type === 'ScrollView' || style.overflow === 'scroll') {
    const isRowScroll = (style.flexDirection ?? 'column') === 'row';
    const contentW = isRowScroll
      ? (node.virtualization?.totalContentSize ??
          laidOutFlow.reduce((s, c) => s + c.modelRect.width, 0) +
            gap * Math.max(0, laidOutFlow.length - 1))
      : innerWidth;
    const contentH = !isRowScroll
      ? (node.virtualization?.totalContentSize ??
          laidOutFlow.reduce((s, c) => s + c.modelRect.height, 0) +
            gap * Math.max(0, laidOutFlow.length - 1))
      : Math.max(0, finalH - padTop - padBottom);
    const vpW = Math.max(0, width - padLeft - padRight);
    const vpH = Math.max(0, finalH - padTop - padBottom);
    scrollMetrics = {
      contentWidth: Math.round(contentW * 100) / 100,
      contentHeight: Math.round(contentH * 100) / 100,
      viewportWidth: Math.round(vpW * 100) / 100,
      viewportHeight: Math.round(vpH * 100) / 100,
      maxScrollX: Math.max(0, Math.round((contentW - vpW) * 100) / 100),
      maxScrollY: Math.max(0, Math.round((contentH - vpH) * 100) / 100),
    };
  }

  const rawVectorDrawList = node.vectorDrawList ?? node.props?.vectorDrawList;
  const normalizedVectorDrawList = normalizeVectorDrawList(rawVectorDrawList);
  const normalizedProps: SceneNodeProps | undefined =
    node.props || normalizedVectorDrawList
      ? {
          ...(node.props ?? {}),
          ...(normalizedVectorDrawList ? { vectorDrawList: normalizedVectorDrawList } : {}),
        }
      : undefined;

  // The input theme is a partial override; the laid-out node carries the resolved `activeTheme`.
  const presentationTransform: PresentationTransform = {
    translateX: finiteOr(style.translateX, 0),
    translateY: finiteOr(style.translateY, 0),
    scale: finiteOr(style.scale, 1),
    scaleX: finiteOr(style.scaleX, 1),
    scaleY: finiteOr(style.scaleY, 1),
    rotate: finiteOr(style.rotate, 0),
    anchorX: finiteOr(style.anchorX, 0.5),
    anchorY: finiteOr(style.anchorY, 0.5),
    opacity: clamp01(style.opacity, 1),
  };
  const presentationRect: Rect = {
    x: modelRect.x,
    y: modelRect.y,
    width: modelRect.width,
    height: modelRect.height,
  };
  const glassEffect = node.glassEffect ? { ...node.glassEffect } : undefined;

  let out: LayoutNode;
  if (node.theme === undefined && !activeTheme) {
    out = {
      ...node,
      style,
      glassEffect,
      modelRect,
      presentationRect,
      presentationTransform,
      children: laidOutChildren,
    } as LayoutNode;
    if (normalizedVectorDrawList) out.vectorDrawList = normalizedVectorDrawList;
    if (normalizedProps) out.props = normalizedProps;
    if (scrollMetrics) out.scrollMetrics = scrollMetrics;
  } else {
    const { theme: _partialTheme, ...nodeFields } = node;
    out = {
      ...nodeFields,
      style,
      ...(normalizedVectorDrawList ? { vectorDrawList: normalizedVectorDrawList } : {}),
      ...(normalizedProps ? { props: normalizedProps } : {}),
      ...(activeTheme ? { theme: activeTheme, borderBox: options.borderBox } : {}),
      glassEffect,
      modelRect,
      presentationRect,
      presentationTransform,
      ...(scrollMetrics ? { scrollMetrics } : {}),
      children: laidOutChildren,
    };
  }
  if (typeof style.width === 'string' && style.width.trim().endsWith('%')) {
    hasAnyPctWidthLayout = true;
    layoutHasPctWidth.add(out);
  } else if (hasAnyPctWidthLayout && style.width == null) {
    for (let i = 0; i < laidOutFlow.length; i++) {
      if (layoutHasPctWidth.has(laidOutFlow[i]!)) {
        layoutHasPctWidth.add(out);
        break;
      }
    }
  }
  return out;
}

function isIdentityPresentationTransform(tr: Partial<PresentationTransform> | undefined): boolean {
  if (!tr) return true;
  return (
    (tr.translateX === 0 || tr.translateX === undefined) &&
    (tr.translateY === 0 || tr.translateY === undefined) &&
    (tr.scale === 1 || tr.scale === undefined) &&
    (tr.scaleX === 1 || tr.scaleX === undefined) &&
    (tr.scaleY === 1 || tr.scaleY === undefined) &&
    (tr.rotate === 0 || tr.rotate === undefined)
  );
}

/**
 * Computes the screen-space visual bounding rect (AABB) of a node in the Presentation Layer,
 * accounting for translateX/Y, scale, scaleX/Y, rotate (radians), and anchorX/Y (default 0.5).
 */
export function getVisualRect(node: PresentedNodeLike): Rect {
  const rect = (node.presentationRect ?? node.modelRect)!;
  const tr = node.presentationTransform;
  if (isIdentityPresentationTransform(tr)) {
    const x0 = rect.x;
    const x1 = rect.x + rect.width;
    const y0 = rect.y;
    const y1 = rect.y + rect.height;
    const minX = x0 < x1 ? x0 : x1;
    const maxX = x0 < x1 ? x1 : x0;
    const minY = y0 < y1 ? y0 : y1;
    const maxY = y0 < y1 ? y1 : y0;
    return {
      x: Math.round(minX * 100) / 100,
      y: Math.round(minY * 100) / 100,
      width: Math.round((maxX - minX) * 100) / 100,
      height: Math.round((maxY - minY) * 100) / 100,
    };
  }
  const tx = finiteOr(tr?.translateX, 0);
  const ty = finiteOr(tr?.translateY, 0);
  const scale = finiteOr(tr?.scale, 1);
  const sx = scale * finiteOr(tr?.scaleX, 1);
  const sy = scale * finiteOr(tr?.scaleY, 1);
  const rotate = finiteOr(tr?.rotate, 0);
  const anchorX = finiteOr(tr?.anchorX, 0.5);
  const anchorY = finiteOr(tr?.anchorY, 0.5);

  const ax = rect.x + rect.width * anchorX;
  const ay = rect.y + rect.height * anchorY;

  if (Math.abs(rotate) < 1e-9) {
    const x0 = ax + (rect.x - ax) * sx + tx;
    const x1 = ax + (rect.x + rect.width - ax) * sx + tx;
    const y0 = ay + (rect.y - ay) * sy + ty;
    const y1 = ay + (rect.y + rect.height - ay) * sy + ty;
    const minX = Math.min(x0, x1);
    const maxX = Math.max(x0, x1);
    const minY = Math.min(y0, y1);
    const maxY = Math.max(y0, y1);
    return {
      x: Math.round(minX * 100) / 100,
      y: Math.round(minY * 100) / 100,
      width: Math.round((maxX - minX) * 100) / 100,
      height: Math.round((maxY - minY) * 100) / 100,
    };
  }

  const cos = Math.cos(rotate);
  const sin = Math.sin(rotate);
  const corners: Array<[number, number]> = [
    [rect.x, rect.y],
    [rect.x + rect.width, rect.y],
    [rect.x + rect.width, rect.y + rect.height],
    [rect.x, rect.y + rect.height],
  ];

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const [px, py] of corners) {
    const dx = (px - ax) * sx;
    const dy = (py - ay) * sy;
    const wx = ax + (dx * cos - dy * sin) + tx;
    const wy = ay + (dx * sin + dy * cos) + ty;
    if (wx < minX) minX = wx;
    if (wx > maxX) maxX = wx;
    if (wy < minY) minY = wy;
    if (wy > maxY) maxY = wy;
  }

  return {
    x: Math.round(minX * 100) / 100,
    y: Math.round(minY * 100) / 100,
    width: Math.round((maxX - minX) * 100) / 100,
    height: Math.round((maxY - minY) * 100) / 100,
  };
}

/**
 * Row-major 2D affine matrix in root coordinates: `x' = a*x + b*y + c`, `y' = d*x + e*y + f`
 * (the top two rows of `computePresentationTransformMatrix`, but anchored in root space).
 */
export type AffineMatrix2D = [number, number, number, number, number, number];

/**
 * The geometry fields the presentation-transform helpers read, so serialized scenes
 * (streaming, Detox) can use them as well as `LayoutNode`s.
 */
export interface PresentedNodeLike {
  presentationRect?: Rect;
  modelRect?: Rect;
  presentationTransform?: Partial<PresentationTransform>;
}

/** The node's own presentation transform as a root-space matrix, or `null` when it is the identity. */
function presentationMatrix(node: PresentedNodeLike): AffineMatrix2D | null {
  const tr = node.presentationTransform;
  if (isIdentityPresentationTransform(tr)) return null;
  const tx = finiteOr(tr?.translateX, 0);
  const ty = finiteOr(tr?.translateY, 0);
  const scale = finiteOr(tr?.scale, 1);
  const sx = scale * finiteOr(tr?.scaleX, 1);
  const sy = scale * finiteOr(tr?.scaleY, 1);
  const rotate = finiteOr(tr?.rotate, 0);
  const rotated = Math.abs(rotate) >= 1e-9;
  if (tx === 0 && ty === 0 && sx === 1 && sy === 1 && !rotated) return null;

  const rect = node.presentationRect ?? node.modelRect;
  if (!rect) return null;
  const ax = rect.x + rect.width * finiteOr(tr?.anchorX, 0.5);
  const ay = rect.y + rect.height * finiteOr(tr?.anchorY, 0.5);
  const cos = rotated ? Math.cos(rotate) : 1;
  const sin = rotated ? Math.sin(rotate) : 0;
  // M = T(ax + tx, ay + ty) * R(rotate) * S(sx, sy) * T(-ax, -ay)
  const a = cos * sx;
  const b = -sin * sy;
  const d = sin * sx;
  const e = cos * sy;
  return [a, b, ax + tx - a * ax - b * ay, d, e, ay + ty - d * ax - e * ay];
}

/**
 * Composes the accumulated ancestor matrix (`null` = identity) with the node's own presentation
 * transform. Children are laid out in root space and drawn under this matrix.
 */
export function composeNodeTransform(
  node: PresentedNodeLike,
  parentMatrix: AffineMatrix2D | null
): AffineMatrix2D | null {
  const own = presentationMatrix(node);
  if (!own) return parentMatrix;
  if (!parentMatrix) return own;
  const [m0, m1, m2, m3, m4, m5] = parentMatrix;
  const [n0, n1, n2, n3, n4, n5] = own;
  return [
    m0 * n0 + m1 * n3,
    m0 * n1 + m1 * n4,
    m0 * n2 + m1 * n5 + m2,
    m3 * n0 + m4 * n3,
    m3 * n1 + m4 * n4,
    m3 * n2 + m4 * n5 + m5,
  ];
}

/**
 * Screen-space visual AABB of a node including its ancestors' presentation transforms.
 * `parentMatrix` is the ancestors' accumulated matrix (fold `composeNodeTransform` from the root).
 */
export function getVisualRectWithAncestors(
  node: PresentedNodeLike,
  parentMatrix: AffineMatrix2D | null
): Rect {
  if (!parentMatrix) return getVisualRect(node);
  const [a, b, c, d, e, f] = composeNodeTransform(node, parentMatrix)!;
  const rect = (node.presentationRect ?? node.modelRect)!;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [px, py] of [
    [rect.x, rect.y],
    [rect.x + rect.width, rect.y],
    [rect.x + rect.width, rect.y + rect.height],
    [rect.x, rect.y + rect.height],
  ] as const) {
    const wx = a * px + b * py + c;
    const wy = d * px + e * py + f;
    if (wx < minX) minX = wx;
    if (wx > maxX) maxX = wx;
    if (wy < minY) minY = wy;
    if (wy > maxY) maxY = wy;
  }
  return {
    x: Math.round(minX * 100) / 100,
    y: Math.round(minY * 100) / 100,
    width: Math.round((maxX - minX) * 100) / 100,
    height: Math.round((maxY - minY) * 100) / 100,
  };
}

/**
 * Root-space visual AABB of `target` (matched by identity under `root`) including every
 * ancestor's presentation transform, or `null` when `target` is not in the tree.
 */
export function getVisualRectInScene<T extends PresentedNodeLike & { children?: T[] }>(
  root: T | null,
  target: T,
  parentMatrix: AffineMatrix2D | null = null
): Rect | null {
  if (!root) return null;
  if (root === target) return getVisualRectWithAncestors(root, parentMatrix);
  const childMatrix = composeNodeTransform(root, parentMatrix);
  for (const child of root.children ?? []) {
    const found = getVisualRectInScene(child, target, childMatrix);
    if (found) return found;
  }
  return null;
}

/**
 * Maps a point from the node's parent space into the space its children are laid out in
 * (undoing the node's own transform). Returns `null` for a degenerate (zero-scale) transform.
 */
export function mapPointIntoChildren(
  node: PresentedNodeLike,
  x: number,
  y: number
): { x: number; y: number } | null {
  const m = presentationMatrix(node);
  if (!m) return { x, y };
  const [a, b, c, d, e, f] = m;
  const det = a * e - b * d;
  if (Math.abs(det) < 1e-12) return null;
  const dx = x - c;
  const dy = y - f;
  return { x: (e * dx - b * dy) / det, y: (a * dy - d * dx) / det };
}

function pointInsidePresentedNode(node: LayoutNode, x: number, y: number): boolean {
  const tr = node.presentationTransform;
  const rotate = finiteOr(tr?.rotate, 0);
  if (Math.abs(rotate) < 1e-9) {
    const vis = getVisualRect(node);
    return x >= vis.x && x <= vis.x + vis.width && y >= vis.y && y <= vis.y + vis.height;
  }

  const rect = node.presentationRect ?? node.modelRect;
  const tx = finiteOr(tr?.translateX, 0);
  const ty = finiteOr(tr?.translateY, 0);
  const scale = finiteOr(tr?.scale, 1);
  const sx = scale * finiteOr(tr?.scaleX, 1);
  const sy = scale * finiteOr(tr?.scaleY, 1);
  if (Math.abs(sx) < 1e-9 || Math.abs(sy) < 1e-9) return false;

  const anchorX = finiteOr(tr?.anchorX, 0.5);
  const anchorY = finiteOr(tr?.anchorY, 0.5);
  const ax = rect.x + rect.width * anchorX;
  const ay = rect.y + rect.height * anchorY;

  const dx = x - tx - ax;
  const dy = y - ty - ay;
  const cos = Math.cos(-rotate);
  const sin = Math.sin(-rotate);
  const localX = ax + (dx * cos - dy * sin) / sx;
  const localY = ay + (dx * sin + dy * cos) / sy;

  return (
    localX >= rect.x &&
    localX <= rect.x + rect.width &&
    localY >= rect.y &&
    localY <= rect.y + rect.height
  );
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

interface FlattenedSceneNode {
  node: LayoutNode;
  /** Visual AABB including ancestor transforms. */
  vis: Rect;
}

function flattenSceneByKey(
  node: LayoutNode | null,
  path = 'root',
  out: Map<string, FlattenedSceneNode> = new Map(),
  parentMatrix: AffineMatrix2D | null = null
): Map<string, FlattenedSceneNode> {
  if (!node) return out;
  const key = node.testID ? `id:${node.testID}` : path;
  out.set(key, { node, vis: getVisualRectWithAncestors(node, parentMatrix) });
  const childMatrix = composeNodeTransform(node, parentMatrix);
  for (let i = 0; i < node.children.length; i++) {
    flattenSceneByKey(node.children[i]!, `${path}.${i}`, out, childMatrix);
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
  if (a === b) return true;
  if (!a || !b) {
    const s = a ?? b!;
    return (
      s.backgroundColor === undefined &&
      s.color === undefined &&
      s.borderRadius === undefined &&
      s.borderColor === undefined &&
      s.borderWidth === undefined &&
      s.fontSize === undefined &&
      s.fontWeight === undefined
    );
  }
  return (
    a.backgroundColor === b.backgroundColor &&
    a.color === b.color &&
    a.borderRadius === b.borderRadius &&
    a.borderColor === b.borderColor &&
    a.borderWidth === b.borderWidth &&
    a.fontSize === b.fontSize &&
    a.fontWeight === b.fontWeight
  );
}

function affineMatricesEqual(a: AffineMatrix2D | null, b: AffineMatrix2D | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a[0] === b[0] &&
    a[1] === b[1] &&
    a[2] === b[2] &&
    a[3] === b[3] &&
    a[4] === b[4] &&
    a[5] === b[5]
  );
}

function structuralEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a == null || b == null) return false;
  if (typeof a !== 'object' || typeof b !== 'object') return Object.is(a, b);
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!structuralEqual(a[i], b[i])) return false;
    }
    return true;
  }
  if (Array.isArray(b)) return false;
  const objA = a as Record<string, unknown>;
  const objB = b as Record<string, unknown>;
  let countA = 0;
  for (const k in objA) {
    if (Object.prototype.hasOwnProperty.call(objA, k)) {
      countA++;
      if (!Object.prototype.hasOwnProperty.call(objB, k) || !structuralEqual(objA[k], objB[k])) {
        return false;
      }
    }
  }
  let countB = 0;
  for (const k in objB) {
    if (Object.prototype.hasOwnProperty.call(objB, k)) countB++;
  }
  return countA === countB;
}

function diffNodePair(
  key: string,
  prevNode: LayoutNode,
  prevVis: Rect,
  nextNode: LayoutNode,
  nextVis: Rect,
  damage: DamageRect[]
): void {
  const prevRect = prevNode.presentationRect;
  const nextRect = nextNode.presentationRect;

  if (prevRect.width !== nextRect.width || prevRect.height !== nextRect.height) {
    damage.push({ ...unionRect(prevVis, nextVis), nodeKey: key, reason: 'resized' });
    return;
  }

  if (prevRect.x !== nextRect.x || prevRect.y !== nextRect.y) {
    damage.push({ ...unionRect(prevVis, nextVis), nodeKey: key, reason: 'moved' });
    return;
  }

  const pt = prevNode.presentationTransform;
  const nt = nextNode.presentationTransform;
  if (
    pt.translateX !== nt.translateX ||
    pt.translateY !== nt.translateY ||
    pt.scale !== nt.scale ||
    pt.scaleX !== nt.scaleX ||
    pt.scaleY !== nt.scaleY ||
    pt.rotate !== nt.rotate ||
    pt.anchorX !== nt.anchorX ||
    pt.anchorY !== nt.anchorY ||
    pt.opacity !== nt.opacity ||
    // An ancestor's transform moved this node on screen
    prevVis.x !== nextVis.x ||
    prevVis.y !== nextVis.y ||
    prevVis.width !== nextVis.width ||
    prevVis.height !== nextVis.height
  ) {
    damage.push({ ...unionRect(prevVis, nextVis), nodeKey: key, reason: 'transform' });
    return;
  }

  if ((prevNode.text ?? null) !== (nextNode.text ?? null)) {
    damage.push({ ...nextVis, nodeKey: key, reason: 'text' });
    return;
  }

  if (
    Boolean(prevNode.focused) !== Boolean(nextNode.focused) ||
    (prevNode.selectionStart ?? null) !== (nextNode.selectionStart ?? null) ||
    (prevNode.selectionEnd ?? null) !== (nextNode.selectionEnd ?? null) ||
    Boolean(prevNode.caretVisible) !== Boolean(nextNode.caretVisible) ||
    (prevNode.composingText ?? '') !== (nextNode.composingText ?? '')
  ) {
    damage.push({ ...nextVis, nodeKey: key, reason: 'focus' });
    return;
  }

  if (!glassEffectsEqual(prevNode.glassEffect, nextNode.glassEffect)) {
    damage.push({ ...nextVis, nodeKey: key, reason: 'glass' });
    return;
  }

  const prevVdl = prevNode.vectorDrawList ?? prevNode.props?.vectorDrawList ?? null;
  const nextVdl = nextNode.vectorDrawList ?? nextNode.props?.vectorDrawList ?? null;
  if (
    !visualStylesEqual(prevNode.style, nextNode.style) ||
    (prevNode.svgPath ?? prevNode.props?.svgPath ?? null) !==
      (nextNode.svgPath ?? nextNode.props?.svgPath ?? null) ||
    (prevNode.sfSymbol ?? prevNode.systemImage ?? prevNode.props?.sfSymbol ?? prevNode.props?.systemImage ?? null) !==
      (nextNode.sfSymbol ?? nextNode.systemImage ?? nextNode.props?.sfSymbol ?? nextNode.props?.systemImage ?? null) ||
    (prevVdl !== nextVdl && !structuralEqual(prevVdl, nextVdl))
  ) {
    damage.push({ ...nextVis, nodeKey: key, reason: 'style' });
  }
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

  if (prevScene === nextScene) {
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

  let prevOnly: Map<string, FlattenedSceneNode> | null = null;
  let nextOnly: Map<string, FlattenedSceneNode> | null = null;

  const ensurePrevOnly = () => {
    if (!prevOnly) prevOnly = new Map();
    return prevOnly;
  };
  const ensureNextOnly = () => {
    if (!nextOnly) nextOnly = new Map();
    return nextOnly;
  };

  const emitMovedSubtree = (
    prevNode: LayoutNode,
    nextNode: LayoutNode,
    parentPath: string,
    childIdx: number
  ): boolean => {
    if (!isIdentityPresentationTransform(prevNode.presentationTransform)) return false;
    const prevRect = prevNode.presentationRect;
    const nextRect = nextNode.presentationRect;
    const key = nextNode.testID
      ? `id:${nextNode.testID}`
      : childIdx < 0
        ? parentPath
        : `${parentPath}.${childIdx}`;
    const minX = prevRect.x < nextRect.x ? prevRect.x : nextRect.x;
    const minY = prevRect.y < nextRect.y ? prevRect.y : nextRect.y;
    const px1 = prevRect.x + prevRect.width;
    const nx1 = nextRect.x + nextRect.width;
    const py1 = prevRect.y + prevRect.height;
    const ny1 = nextRect.y + nextRect.height;
    damage.push({
      x: minX,
      y: minY,
      width: (px1 > nx1 ? px1 : nx1) - minX,
      height: (py1 > ny1 ? py1 : ny1) - minY,
      nodeKey: key,
      reason: 'moved',
    });
    const prevChildren = prevNode.children;
    const nextChildren = nextNode.children;
    const len = nextChildren.length;
    if (len === 0) return true;
    const curPath = childIdx < 0 ? parentPath : `${parentPath}.${childIdx}`;
    for (let i = 0; i < len; i++) {
      if (!emitMovedSubtree(prevChildren[i]!, nextChildren[i]!, curPath, i)) {
        // Fallback for non-identity transformed descendant
        walkPair(prevChildren[i]!, nextChildren[i]!, curPath, i, null, null);
      }
    }
    return true;
  };

  const walkPair = (
    prevNode: LayoutNode,
    nextNode: LayoutNode,
    parentPath: string,
    childIdx: number,
    prevParentMatrix: AffineMatrix2D | null,
    nextParentMatrix: AffineMatrix2D | null
  ): void => {
    // O(1) short-circuit for reference-identical unchanged subtrees under identical ancestor transforms.
    if (prevNode === nextNode && affineMatricesEqual(prevParentMatrix, nextParentMatrix)) {
      return;
    }

    if (prevParentMatrix === null && nextParentMatrix === null) {
      const shifted = layoutShiftOrigins.get(nextNode);
      if (shifted && shifted.from === prevNode && (shifted.dx !== 0 || shifted.dy !== 0)) {
        if (emitMovedSubtree(prevNode, nextNode, parentPath, childIdx)) return;
      }
    }

    const prevId = prevNode.testID;
    const nextId = nextNode.testID;
    const path = childIdx < 0 ? parentPath : !prevId || !nextId ? `${parentPath}.${childIdx}` : '';

    if (prevId !== nextId) {
      const fullPath = path || `${parentPath}.${childIdx}`;
      flattenSceneByKey(prevNode, fullPath, ensurePrevOnly(), prevParentMatrix);
      flattenSceneByKey(nextNode, fullPath, ensureNextOnly(), nextParentMatrix);
      return;
    }

    const bothIdentity =
      prevParentMatrix === null &&
      nextParentMatrix === null &&
      isIdentityPresentationTransform(prevNode.presentationTransform) &&
      isIdentityPresentationTransform(nextNode.presentationTransform);

    let prevChildMatrix: AffineMatrix2D | null;
    let nextChildMatrix: AffineMatrix2D | null;
    if (bothIdentity && immutableLayoutNodes.has(prevNode) && immutableLayoutNodes.has(nextNode)) {
      const prevRect = prevNode.presentationRect;
      const nextRect = nextNode.presentationRect;
      const pProps = prevNode.props;
      const nProps = nextNode.props;
      const prevVdl = prevNode.vectorDrawList ?? pProps?.vectorDrawList ?? null;
      const nextVdl = nextNode.vectorDrawList ?? nProps?.vectorDrawList ?? null;
      const sameBasics =
        prevRect.x === nextRect.x &&
        prevRect.y === nextRect.y &&
        prevRect.width === nextRect.width &&
        prevRect.height === nextRect.height &&
        prevNode.presentationTransform.opacity === nextNode.presentationTransform.opacity &&
        prevNode.presentationTransform.anchorX === nextNode.presentationTransform.anchorX &&
        prevNode.presentationTransform.anchorY === nextNode.presentationTransform.anchorY &&
        (prevNode.text ?? null) === (nextNode.text ?? null) &&
        Boolean(prevNode.focused) === Boolean(nextNode.focused) &&
        (prevNode.selectionStart ?? null) === (nextNode.selectionStart ?? null) &&
        (prevNode.selectionEnd ?? null) === (nextNode.selectionEnd ?? null) &&
        Boolean(prevNode.caretVisible) === Boolean(nextNode.caretVisible) &&
        (prevNode.composingText ?? '') === (nextNode.composingText ?? '') &&
        glassEffectsEqual(prevNode.glassEffect, nextNode.glassEffect) &&
        visualStylesEqual(prevNode.style, nextNode.style) &&
        (prevNode.svgPath ?? pProps?.svgPath ?? null) === (nextNode.svgPath ?? nProps?.svgPath ?? null) &&
        (prevNode.sfSymbol ?? prevNode.systemImage ?? pProps?.sfSymbol ?? pProps?.systemImage ?? null) ===
          (nextNode.sfSymbol ?? nextNode.systemImage ?? nProps?.sfSymbol ?? nProps?.systemImage ?? null) &&
        (prevVdl === nextVdl || structuralEqual(prevVdl, nextVdl));
      if (!sameBasics) {
        const nextKey = nextId ? `id:${nextId}` : path;
        diffNodePair(nextKey, prevNode, prevRect, nextNode, nextRect, damage);
      }
      prevChildMatrix = null;
      nextChildMatrix = null;
    } else {
      const nextKey = nextId ? `id:${nextId}` : path;
      const prevVis = getVisualRectWithAncestors(prevNode, prevParentMatrix);
      const nextVis = getVisualRectWithAncestors(nextNode, nextParentMatrix);
      diffNodePair(nextKey, prevNode, prevVis, nextNode, nextVis, damage);
      prevChildMatrix = composeNodeTransform(prevNode, prevParentMatrix);
      nextChildMatrix = composeNodeTransform(nextNode, nextParentMatrix);
    }

    const prevChildren = prevNode.children;
    const nextChildren = nextNode.children;
    const pLen = prevChildren.length;
    const nLen = nextChildren.length;
    if (pLen === 0 && nLen === 0) return;
    const minLen = pLen < nLen ? pLen : nLen;
    const curPath = path || (childIdx < 0 ? parentPath : `${parentPath}.${childIdx}`);

    for (let i = 0; i < minLen; i++) {
      walkPair(prevChildren[i]!, nextChildren[i]!, curPath, i, prevChildMatrix, nextChildMatrix);
    }
    if (pLen > minLen) {
      const pMap = ensurePrevOnly();
      for (let i = minLen; i < pLen; i++) {
        flattenSceneByKey(prevChildren[i]!, `${curPath}.${i}`, pMap, prevChildMatrix);
      }
    }
    if (nLen > minLen) {
      const nMap = ensureNextOnly();
      for (let i = minLen; i < nLen; i++) {
        flattenSceneByKey(nextChildren[i]!, `${curPath}.${i}`, nMap, nextChildMatrix);
      }
    }
  };

  walkPair(prevScene!, nextScene!, 'root', -1, null, null);

  const unmatchedPrev = prevOnly as Map<string, FlattenedSceneNode> | null;
  const unmatchedNext = nextOnly as Map<string, FlattenedSceneNode> | null;

  if (unmatchedNext) {
    for (const [key, { node: nextNode, vis: nextVis }] of unmatchedNext) {
      const prevEntry = unmatchedPrev?.get(key);
      if (!prevEntry) {
        damage.push({ ...nextVis, nodeKey: key, reason: 'added' });
        continue;
      }
      diffNodePair(key, prevEntry.node, prevEntry.vis, nextNode, nextVis, damage);
    }
  }

  if (unmatchedPrev) {
    for (const [key, { vis: prevVis }] of unmatchedPrev) {
      if (!unmatchedNext?.has(key)) {
        damage.push({ ...prevVis, nodeKey: key, reason: 'removed' });
      }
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
  if (!node || node.style?.hidden === true || (node.presentationTransform?.opacity ?? 1) <= 0.01) {
    return null;
  }

  const inside = pointInsidePresentedNode(node, x, y);

  if (!inside && node.style?.overflow === 'hidden') {
    return null;
  }

  // Children are laid out in root space but presented under this node's transform:
  // map the point through its inverse before descending.
  const local = mapPointIntoChildren(node, x, y);
  if (!local) return null;

  // Traverse in reverse paint order (highest zIndex first, then top-most child first)
  const children = node.children ?? [];
  let orderedChildren = children;
  if (children.length > 1 && children.some((c) => (c.style?.zIndex ?? 0) !== 0)) {
    orderedChildren = children
      .map((child, idx) => ({ child, idx, z: child.style?.zIndex ?? 0 }))
      .sort((a, b) => (a.z !== b.z ? a.z - b.z : a.idx - b.idx))
      .map((entry) => entry.child);
  }

  for (let i = orderedChildren.length - 1; i >= 0; i--) {
    const child = orderedChildren[i]!;
    const hit = hitTest(child, local.x, local.y, interactiveOnly);
    if (hit) return hit;

    // Strict overlay hit-test trapping: an active overlay/backdrop covering (x, y)
    // blocks all pointer events from falling through to underlying siblings.
    const isTrap =
      child.trapsHitTest === true ||
      child.overlayRole === 'backdrop' ||
      child.overlayRole === 'modal' ||
      child.overlayRole === 'sheet' ||
      child.overlayRole === 'alert';
    if (isTrap && (child.presentationTransform?.opacity ?? 1) > 0.01) {
      if (pointInsidePresentedNode(child, local.x, local.y)) {
        return null;
      }
    }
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
export function findByTestId<N extends { testID?: unknown; children?: readonly N[] }>(
  node: N | null,
  testId: string
): N | null {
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
export interface AccessibilitySourceNode extends PresentedNodeLike {
  type: string;
  testID?: string;
  text?: string;
  placeholder?: string;
  accessibilityRole?: string;
  accessibilityLabel?: string;
  style?: { hidden?: boolean };
  focused?: boolean;
  onPress?: unknown;
  onChangeText?: unknown;
  interactive?: boolean;
  glassEffect?: GlassEffectDescriptor;
  children?: readonly AccessibilitySourceNode[];
}

export function buildAccessibilityTree(node: AccessibilitySourceNode | null): AccessibilityNode | null {
  return buildAccessibilityNode(node, null, false);
}

function buildAccessibilityNode(
  node: AccessibilitySourceNode | null,
  parentMatrix: AffineMatrix2D | null,
  parentRounded: boolean
): AccessibilityNode | null {
  if (!node || (node.style as { hidden?: boolean } | undefined)?.hidden === true) return null;
  const layoutNode = node as LayoutNode;
  const isReusable = parentMatrix === null && reusableLayoutNodes.has(layoutNode);
  if (isReusable) {
    const cached = a11yNodeCache.get(layoutNode);
    if (cached !== undefined) return cached;
  }
  const rounded = parentRounded || immutableLayoutNodes.has(layoutNode) || layoutShiftOrigins.has(layoutNode);
  const isPlainIdentity =
    parentMatrix === null && isIdentityPresentationTransform(node.presentationTransform);
  const vis =
    isPlainIdentity && rounded
      ? (node.presentationRect ?? node.modelRect)!
      : getVisualRectWithAncestors(node, parentMatrix);
  const childMatrix = isPlainIdentity ? null : composeNodeTransform(node, parentMatrix);
  const role = node.accessibilityRole ?? inferRole(node.type);
  const isInteractive = Boolean(
    node.interactive ||
      typeof node.onPress === 'function' ||
      typeof node.onChangeText === 'function' ||
      node.type === 'Button' ||
      node.type === 'TextInput' ||
      role === 'button' ||
      role === 'tab' ||
      role === 'link' ||
      role === 'switch' ||
      role === 'checkbox'
  );

  const srcChildren = node.children;
  const children: AccessibilityNode[] = [];
  if (srcChildren && srcChildren.length > 0) {
    for (let i = 0; i < srcChildren.length; i++) {
      const built = buildAccessibilityNode(srcChildren[i]!, childMatrix, rounded);
      if (built !== null) children.push(built);
    }
  }

  const bounds = {
    x: Math.round(vis.x),
    y: Math.round(vis.y),
    width: Math.round(vis.width),
    height: Math.round(vis.height),
  };
  const label = node.accessibilityLabel ?? node.text ?? node.placeholder ?? null;
  const value = node.type === 'TextInput' ? (node.text ?? '') : undefined;
  let out: AccessibilityNode;
  if (!node.focused && !isInteractive && !node.glassEffect) {
    out = {
      type: node.type,
      testID: node.testID ?? null,
      role,
      label,
      value,
      bounds,
      children,
    };
  } else {
    out = {
      type: node.type,
      testID: node.testID ?? null,
      role,
      label,
      value,
      ...(node.focused ? { focused: true } : {}),
      ...(isInteractive ? { interactive: true } : {}),
      bounds,
      ...(node.glassEffect ? { glassEffect: { ...node.glassEffect } } : {}),
      children,
    };
  }
  if (isReusable) {
    a11yNodeCache.set(layoutNode, out);
  }
  return out;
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
