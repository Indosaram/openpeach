/**
 * @openpeach/react-native — `react-native-svg` Bridge
 *
 * Lowers `react-native-svg` primitive components and `<SvgXml>` directly into
 * OpenPeach `VectorDrawList` IR rendered natively by CanvasKit / Skia.
 *
 * Browser-safe: zero `node:*` or `bun:*` imports.
 */

import React, { type ReactNode } from 'react';
import {
  normalizeVectorDrawList,
  type PaintStyle,
  type StrokeLineCap,
  type StrokeLineJoin,
  type VectorClipPathOp,
  type VectorDrawList,
  type VectorDrawOp,
  type VectorGradientStop,
  type VectorGroupOp,
  type VectorLinearGradient,
  type VectorPaint,
  type VectorRadialGradient,
  type VectorTextOp,
  type VectorTransform,
  type VectorViewBox,
} from '../../../core/src/scene.ts';

// ============================================================================
// Public Types
// ============================================================================

export type NumberProp = string | number;

export interface SvgCommonProps {
  id?: string;
  fill?: string;
  fillOpacity?: NumberProp;
  fillRule?: 'nonzero' | 'evenodd';
  stroke?: string;
  strokeOpacity?: NumberProp;
  strokeWidth?: NumberProp;
  strokeLinecap?: StrokeLineCap;
  strokeLinejoin?: StrokeLineJoin;
  strokeMiterlimit?: NumberProp;
  strokeDasharray?: string | ReadonlyArray<NumberProp> | number;
  strokeDashoffset?: NumberProp;
  opacity?: NumberProp;
  clipPath?: string;
  clipRule?: 'nonzero' | 'evenodd';
  transform?: string | Record<string, unknown>;
  translate?: NumberProp | readonly [NumberProp, NumberProp];
  translateX?: NumberProp;
  translateY?: NumberProp;
  x?: NumberProp;
  y?: NumberProp;
  scale?: NumberProp | readonly [NumberProp, NumberProp];
  scaleX?: NumberProp;
  scaleY?: NumberProp;
  rotation?: NumberProp;
  origin?: NumberProp | readonly [NumberProp, NumberProp];
  originX?: NumberProp;
  originY?: NumberProp;
  color?: string;
  style?: unknown;
  children?: ReactNode;
  [key: string]: unknown;
}

export interface SvgProps extends SvgCommonProps {
  width?: NumberProp;
  height?: NumberProp;
  viewBox?: string | VectorViewBox;
  preserveAspectRatio?: string;
  title?: string;
  testID?: string;
  accessibilityLabel?: string;
  accessibilityRole?: string;
  onPress?: () => void;
}

export interface PathProps extends SvgCommonProps {
  d?: string;
  trimStart?: NumberProp;
  trimEnd?: NumberProp;
}

export interface RectProps extends SvgCommonProps {
  x?: NumberProp;
  y?: NumberProp;
  width?: NumberProp;
  height?: NumberProp;
  rx?: NumberProp;
  ry?: NumberProp;
}

export interface CircleProps extends SvgCommonProps {
  cx?: NumberProp;
  cy?: NumberProp;
  r?: NumberProp;
}

export interface EllipseProps extends SvgCommonProps {
  cx?: NumberProp;
  cy?: NumberProp;
  rx?: NumberProp;
  ry?: NumberProp;
}

export interface LineProps extends SvgCommonProps {
  x1?: NumberProp;
  y1?: NumberProp;
  x2?: NumberProp;
  y2?: NumberProp;
}

export interface PolylineProps extends SvgCommonProps {
  points?: string | ReadonlyArray<readonly [number, number]>;
}

export interface PolygonProps extends SvgCommonProps {
  points?: string | ReadonlyArray<readonly [number, number]>;
}

export interface GProps extends SvgCommonProps {}

export interface DefsProps {
  children?: ReactNode;
  [key: string]: unknown;
}

export interface LinearGradientProps {
  id?: string;
  x1?: NumberProp;
  y1?: NumberProp;
  x2?: NumberProp;
  y2?: NumberProp;
  gradientUnits?: 'objectBoundingBox' | 'userSpaceOnUse';
  children?: ReactNode;
  [key: string]: unknown;
}

export interface RadialGradientProps {
  id?: string;
  cx?: NumberProp;
  cy?: NumberProp;
  r?: NumberProp;
  rx?: NumberProp;
  ry?: NumberProp;
  fx?: NumberProp;
  fy?: NumberProp;
  gradientUnits?: 'objectBoundingBox' | 'userSpaceOnUse';
  children?: ReactNode;
  [key: string]: unknown;
}

export interface StopProps {
  offset?: NumberProp;
  stopColor?: string;
  stopOpacity?: NumberProp;
  [key: string]: unknown;
}

export interface ClipPathProps {
  id?: string;
  clipRule?: 'nonzero' | 'evenodd';
  children?: ReactNode;
  [key: string]: unknown;
}

export interface TextProps extends SvgCommonProps {
  x?: NumberProp;
  y?: NumberProp;
  dx?: NumberProp;
  dy?: NumberProp;
  fontSize?: NumberProp;
  fontFamily?: string;
  fontWeight?: string | number;
  textAnchor?: 'start' | 'middle' | 'end';
}

export interface TSpanProps extends TextProps {}

export interface SvgXmlProps extends Omit<SvgProps, 'children'> {
  xml?: string | null;
  override?: Partial<SvgProps>;
}

// ============================================================================
// Internal AST & Tag Registry
// ============================================================================

type SvgElementTag =
  | 'svg'
  | 'path'
  | 'rect'
  | 'circle'
  | 'ellipse'
  | 'line'
  | 'polyline'
  | 'polygon'
  | 'g'
  | 'defs'
  | 'linearGradient'
  | 'radialGradient'
  | 'stop'
  | 'clipPath'
  | 'text'
  | 'tspan';

interface SvgAstNode {
  tag: SvgElementTag;
  props: Record<string, unknown>;
  children: Array<SvgAstNode | string>;
}

interface ClipDef {
  clipOps: VectorDrawOp[];
  clipRule?: 'nonzero' | 'evenodd';
}

interface SvgDefsContext {
  gradients: Map<string, VectorLinearGradient | VectorRadialGradient>;
  clipPaths: Map<string, ClipDef>;
  viewBox?: VectorViewBox;
}

const SVG_TAG_SYMBOL = Symbol.for('openpeach.react-native-svg.tag');

type TaggedSvgComponent<P> = React.FC<P> & {
  [SVG_TAG_SYMBOL]?: SvgElementTag;
  displayName?: string;
};

function createSvgPrimitiveComponent<P extends Record<string, unknown>>(
  tag: SvgElementTag,
  displayName: string
): TaggedSvgComponent<P> {
  const Component: TaggedSvgComponent<P> = (_props: P) => null;
  Component.displayName = displayName;
  Component[SVG_TAG_SYMBOL] = tag;
  return Component;
}

// ============================================================================
// Parsing Helpers (Numbers, ViewBox, Points, Colors, Transforms, URLs)
// ============================================================================

function parseFiniteNumber(val: unknown, fallback = 0): number {
  if (typeof val === 'number') {
    return Number.isFinite(val) ? val : fallback;
  }
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (!trimmed) return fallback;
    const stripped = trimmed.replace(/px$/i, '');
    const parsed = Number.parseFloat(stripped);
    return Number.isFinite(parsed) ? parsed : fallback;
  }
  return fallback;
}

function parseOptionalNumber(val: unknown): number | undefined {
  if (val === undefined || val === null || val === '') return undefined;
  const n = parseFiniteNumber(val, Number.NaN);
  return Number.isFinite(n) ? n : undefined;
}

function parseUnitRatio(val: unknown, fallback: number): number {
  if (typeof val === 'number') {
    return Number.isFinite(val) ? val : fallback;
  }
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (!trimmed) return fallback;
    if (trimmed.endsWith('%')) {
      const pct = Number.parseFloat(trimmed.slice(0, -1));
      return Number.isFinite(pct) ? pct / 100 : fallback;
    }
    const num = Number.parseFloat(trimmed);
    return Number.isFinite(num) ? num : fallback;
  }
  return fallback;
}

function parseGradientCoord(
  val: unknown,
  fallback: number,
  units: 'objectBoundingBox' | 'userSpaceOnUse',
  axisSize: number
): number {
  if (val === undefined || val === null || val === '') return fallback;
  if (typeof val === 'number') {
    return Number.isFinite(val) ? val : fallback;
  }
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (!trimmed) return fallback;
    if (trimmed.endsWith('%')) {
      const pct = Number.parseFloat(trimmed.slice(0, -1));
      if (!Number.isFinite(pct)) return fallback;
      return units === 'userSpaceOnUse' ? (pct / 100) * axisSize : pct / 100;
    }
    const num = Number.parseFloat(trimmed);
    return Number.isFinite(num) ? num : fallback;
  }
  return fallback;
}

function clampUnit(val: number): number {
  if (!Number.isFinite(val)) return 0;
  return Math.max(0, Math.min(1, val));
}

export function parseViewBox(viewBox: string | VectorViewBox | undefined | null): VectorViewBox | undefined {
  if (!viewBox) return undefined;
  if (typeof viewBox === 'object') {
    const x = parseFiniteNumber(viewBox.x, 0);
    const y = parseFiniteNumber(viewBox.y, 0);
    const width = parseFiniteNumber(viewBox.width, 0);
    const height = parseFiniteNumber(viewBox.height, 0);
    if (width > 0 && height > 0) {
      return { x, y, width, height };
    }
    return undefined;
  }
  if (typeof viewBox === 'string') {
    const parts = viewBox
      .trim()
      .split(/[\s,]+/)
      .map((s) => Number.parseFloat(s))
      .filter((n) => Number.isFinite(n));
    if (parts.length >= 4 && parts[2]! > 0 && parts[3]! > 0) {
      return {
        x: parts[0]!,
        y: parts[1]!,
        width: parts[2]!,
        height: parts[3]!,
      };
    }
  }
  return undefined;
}

export function parseSvgPoints(
  points: string | ReadonlyArray<readonly [number, number]> | undefined
): Array<[number, number]> {
  if (!points) return [];
  if (Array.isArray(points)) {
    const out: Array<[number, number]> = [];
    for (const pt of points) {
      if (Array.isArray(pt) && pt.length >= 2) {
        const x = parseFiniteNumber(pt[0], Number.NaN);
        const y = parseFiniteNumber(pt[1], Number.NaN);
        if (Number.isFinite(x) && Number.isFinite(y)) {
          out.push([x, y]);
        }
      }
    }
    return out;
  }
  if (typeof points === 'string') {
    const nums = points
      .trim()
      .split(/[\s,]+/)
      .map((s) => Number.parseFloat(s))
      .filter((n) => Number.isFinite(n));
    const out: Array<[number, number]> = [];
    for (let i = 0; i + 1 < nums.length; i += 2) {
      out.push([nums[i]!, nums[i + 1]!]);
    }
    return out;
  }
  return [];
}

function parseDashArray(
  val: string | ReadonlyArray<NumberProp> | number | undefined
): number[] | undefined {
  if (val === undefined || val === null || val === '' || val === 'none') return undefined;
  if (typeof val === 'number') {
    return Number.isFinite(val) && val > 0 ? [val, val] : undefined;
  }
  if (Array.isArray(val)) {
    const nums = val.map((v) => parseFiniteNumber(v, -1)).filter((n) => n >= 0);
    return nums.length > 0 ? nums : undefined;
  }
  if (typeof val === 'string') {
    const nums = val
      .trim()
      .split(/[\s,]+/)
      .map((s) => Number.parseFloat(s))
      .filter((n) => Number.isFinite(n) && n >= 0);
    return nums.length > 0 ? nums : undefined;
  }
  return undefined;
}

function extractUrlRefId(val: unknown): string | null {
  if (typeof val !== 'string') return null;
  const match = val.trim().match(/^url\(\s*['"]?#([^'")\s]+)['"]?\s*\)$/i);
  return match ? match[1]! : null;
}

/**
 * Applies `stopOpacity` (< 1) into a hex/rgb color string so gradient stops
 * preserve per-stop transparency in `VectorGradientStop`.
 */
function applyOpacityToColor(color: string, opacity: number): string {
  const alpha = clampUnit(opacity);
  if (alpha >= 0.999) return color;
  const trimmed = color.trim();
  if (trimmed.startsWith('#')) {
    const hex = trimmed.slice(1);
    let r = 0;
    let g = 0;
    let b = 0;
    let baseA = 1;
    if (hex.length === 3 || hex.length === 4) {
      r = Number.parseInt(hex[0]! + hex[0]!, 16);
      g = Number.parseInt(hex[1]! + hex[1]!, 16);
      b = Number.parseInt(hex[2]! + hex[2]!, 16);
      if (hex.length === 4) {
        baseA = Number.parseInt(hex[3]! + hex[3]!, 16) / 255;
      }
    } else if (hex.length === 6 || hex.length === 8) {
      r = Number.parseInt(hex.slice(0, 2), 16);
      g = Number.parseInt(hex.slice(2, 4), 16);
      b = Number.parseInt(hex.slice(4, 6), 16);
      if (hex.length === 8) {
        baseA = Number.parseInt(hex.slice(6, 8), 16) / 255;
      }
    } else {
      return trimmed;
    }
    if ([r, g, b].every((n) => Number.isFinite(n))) {
      const finalA = Math.round(baseA * alpha * 1000) / 1000;
      return `rgba(${r}, ${g}, ${b}, ${finalA})`;
    }
  }
  const rgbMatch = trimmed.match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/i);
  if (rgbMatch) {
    const r = Number.parseFloat(rgbMatch[1]!);
    const g = Number.parseFloat(rgbMatch[2]!);
    const b = Number.parseFloat(rgbMatch[3]!);
    const baseA = rgbMatch[4] !== undefined ? Number.parseFloat(rgbMatch[4]!) : 1;
    const finalA = Math.round(clampUnit(baseA) * alpha * 1000) / 1000;
    return `rgba(${r}, ${g}, ${b}, ${finalA})`;
  }
  return trimmed;
}

type AffineMatrix = [number, number, number, number, number, number];

function multiplyAffine(m1: AffineMatrix, m2: AffineMatrix): AffineMatrix {
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
  ];
}

function isIdentityMatrix(m: AffineMatrix): boolean {
  return (
    Math.abs(m[0] - 1) < 1e-9 &&
    Math.abs(m[1]) < 1e-9 &&
    Math.abs(m[2]) < 1e-9 &&
    Math.abs(m[3] - 1) < 1e-9 &&
    Math.abs(m[4]) < 1e-9 &&
    Math.abs(m[5]) < 1e-9
  );
}

export function parseSvgTransform(
  props: Record<string, unknown>,
  includeXYAsTranslate = false
): VectorTransform | undefined {
  let matrix: AffineMatrix = [1, 0, 0, 1, 0, 0];
  let hasTransform = false;

  const applyMat = (m: AffineMatrix) => {
    matrix = multiplyAffine(matrix, m);
    hasTransform = true;
  };

  // 1. Parse SVG `transform` string (e.g. "translate(10, 20) rotate(45 50 50) scale(2)")
  const rawTransform = props.transform;
  if (typeof rawTransform === 'string' && rawTransform.trim().length > 0) {
    const fnRegex = /([a-zA-Z]+)\s*\(([^)]*)\)/g;
    let match: RegExpExecArray | null;
    while ((match = fnRegex.exec(rawTransform)) !== null) {
      const fnName = match[1]!.toLowerCase();
      const args = match[2]!
        .trim()
        .split(/[\s,]+/)
        .filter(Boolean)
        .map((s) => Number.parseFloat(s))
        .filter((n) => Number.isFinite(n));

      if (fnName === 'translate' && args.length >= 1) {
        const tx = args[0]!;
        const ty = args[1] ?? 0;
        applyMat([1, 0, 0, 1, tx, ty]);
      } else if (fnName === 'scale' && args.length >= 1) {
        const sx = args[0]!;
        const sy = args[1] ?? sx;
        applyMat([sx, 0, 0, sy, 0, 0]);
      } else if (fnName === 'rotate' && args.length >= 1) {
        const rad = (args[0]! * Math.PI) / 180;
        const cos = Math.cos(rad);
        const sin = Math.sin(rad);
        if (args.length >= 3) {
          const cx = args[1]!;
          const cy = args[2]!;
          applyMat([1, 0, 0, 1, cx, cy]);
          applyMat([cos, sin, -sin, cos, 0, 0]);
          applyMat([1, 0, 0, 1, -cx, -cy]);
        } else {
          applyMat([cos, sin, -sin, cos, 0, 0]);
        }
      } else if (fnName === 'skewx' && args.length >= 1) {
        const rad = (args[0]! * Math.PI) / 180;
        applyMat([1, 0, Math.tan(rad), 1, 0, 0]);
      } else if (fnName === 'skewy' && args.length >= 1) {
        const rad = (args[0]! * Math.PI) / 180;
        applyMat([1, Math.tan(rad), 0, 1, 0, 0]);
      } else if (fnName === 'matrix' && args.length >= 6) {
        applyMat([args[0]!, args[1]!, args[2]!, args[3]!, args[4]!, args[5]!]);
      }
    }
  }

  // 2. React Native SVG direct transform props (x, y, translate, translateX, translateY, rotation, scale, scaleX, scaleY, origin)
  let tx = parseOptionalNumber(props.translateX) ?? 0;
  let ty = parseOptionalNumber(props.translateY) ?? 0;
  if (props.translate !== undefined) {
    if (Array.isArray(props.translate)) {
      tx += parseFiniteNumber(props.translate[0], 0);
      ty += parseFiniteNumber(props.translate[1], 0);
    } else if (typeof props.translate === 'string') {
      const parts = props.translate.trim().split(/[\s,]+/).map((s) => Number.parseFloat(s));
      if (Number.isFinite(parts[0])) tx += parts[0]!;
      if (Number.isFinite(parts[1])) ty += parts[1]!;
    } else if (typeof props.translate === 'number' && Number.isFinite(props.translate)) {
      tx += props.translate;
      ty += props.translate;
    }
  }
  if (includeXYAsTranslate) {
    tx += parseOptionalNumber(props.x) ?? 0;
    ty += parseOptionalNumber(props.y) ?? 0;
  }

  let ox = parseOptionalNumber(props.originX) ?? 0;
  let oy = parseOptionalNumber(props.originY) ?? 0;
  if (props.origin !== undefined) {
    if (Array.isArray(props.origin)) {
      ox = parseFiniteNumber(props.origin[0], ox);
      oy = parseFiniteNumber(props.origin[1], oy);
    } else if (typeof props.origin === 'string') {
      const parts = props.origin.trim().split(/[\s,]+/).map((s) => Number.parseFloat(s));
      if (Number.isFinite(parts[0])) ox = parts[0]!;
      if (Number.isFinite(parts[1])) oy = parts[1]!;
    } else if (typeof props.origin === 'number' && Number.isFinite(props.origin)) {
      ox = props.origin;
      oy = props.origin;
    }
  }

  const rotDeg = parseOptionalNumber(props.rotation);
  let sx = parseOptionalNumber(props.scaleX);
  let sy = parseOptionalNumber(props.scaleY);
  if (props.scale !== undefined) {
    if (Array.isArray(props.scale)) {
      sx = (sx ?? 1) * parseFiniteNumber(props.scale[0], 1);
      sy = (sy ?? 1) * parseFiniteNumber(props.scale[1], 1);
    } else if (typeof props.scale === 'string') {
      const parts = props.scale.trim().split(/[\s,]+/).map((s) => Number.parseFloat(s));
      const s0 = Number.isFinite(parts[0]) ? parts[0]! : 1;
      const s1 = Number.isFinite(parts[1]) ? parts[1]! : s0;
      sx = (sx ?? 1) * s0;
      sy = (sy ?? 1) * s1;
    } else if (typeof props.scale === 'number' && Number.isFinite(props.scale)) {
      sx = (sx ?? 1) * props.scale;
      sy = (sy ?? 1) * props.scale;
    }
  }

  const hasDirectProps =
    tx !== 0 ||
    ty !== 0 ||
    (rotDeg !== undefined && rotDeg !== 0) ||
    (sx !== undefined && sx !== 1) ||
    (sy !== undefined && sy !== 1);

  if (hasDirectProps) {
    if (tx !== 0 || ty !== 0) {
      applyMat([1, 0, 0, 1, tx, ty]);
    }
    if (ox !== 0 || oy !== 0) {
      applyMat([1, 0, 0, 1, ox, oy]);
    }
    if (rotDeg !== undefined && rotDeg !== 0) {
      const rad = (rotDeg * Math.PI) / 180;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      applyMat([cos, sin, -sin, cos, 0, 0]);
    }
    if ((sx !== undefined && sx !== 1) || (sy !== undefined && sy !== 1)) {
      applyMat([sx ?? 1, 0, 0, sy ?? 1, 0, 0]);
    }
    if (ox !== 0 || oy !== 0) {
      applyMat([1, 0, 0, 1, -ox, -oy]);
    }
  }

  if (!hasTransform || isIdentityMatrix(matrix)) {
    return undefined;
  }

  return { matrix };
}

function resolvePaintValue(
  raw: unknown,
  defs: SvgDefsContext,
  currentColor?: string
): VectorPaint | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;

  const lower = trimmed.toLowerCase();
  if (lower === 'none' || lower === 'transparent') {
    return 'none';
  }
  if (lower === 'currentcolor') {
    return currentColor ?? '#000000';
  }

  const refId = extractUrlRefId(trimmed);
  if (refId !== null) {
    const resolved = defs.gradients.get(refId);
    if (resolved) {
      return resolved;
    }
    // Safe fallback for undefined gradient references (e.g. fill="url(#missing)")
    return 'none';
  }

  return trimmed;
}

function buildPaintStyle(
  props: Record<string, unknown>,
  defs: SvgDefsContext,
  inheritedHasFill: boolean,
  allowDefaultFill: boolean,
  currentColor?: string
): PaintStyle | undefined {
  const paint: PaintStyle = {};
  let hasAny = false;

  const fillVal = resolvePaintValue(props.fill, defs, currentColor);
  if (fillVal !== undefined) {
    paint.fill = fillVal;
    hasAny = true;
  }

  const strokeVal = resolvePaintValue(props.stroke, defs, currentColor);
  if (strokeVal !== undefined) {
    paint.stroke = strokeVal;
    hasAny = true;
  }

  const fillOpacity = parseOptionalNumber(props.fillOpacity ?? props['fill-opacity']);
  if (fillOpacity !== undefined) {
    paint.fillOpacity = clampUnit(fillOpacity);
    hasAny = true;
  }

  const fillRuleRaw = props.fillRule ?? props['fill-rule'];
  if (fillRuleRaw === 'evenodd' || fillRuleRaw === 'nonzero') {
    paint.fillRule = fillRuleRaw;
    hasAny = true;
  }

  const strokeOpacity = parseOptionalNumber(props.strokeOpacity ?? props['stroke-opacity']);
  if (strokeOpacity !== undefined) {
    paint.strokeOpacity = clampUnit(strokeOpacity);
    hasAny = true;
  }

  const strokeWidth = parseOptionalNumber(props.strokeWidth ?? props['stroke-width']);
  if (strokeWidth !== undefined) {
    paint.strokeWidth = Math.max(0, strokeWidth);
    hasAny = true;
  }

  const lineCapRaw = props.strokeLinecap ?? props['stroke-linecap'];
  if (lineCapRaw === 'butt' || lineCapRaw === 'round' || lineCapRaw === 'square') {
    paint.strokeLineCap = lineCapRaw;
    hasAny = true;
  }

  const lineJoinRaw = props.strokeLinejoin ?? props['stroke-linejoin'];
  if (lineJoinRaw === 'miter' || lineJoinRaw === 'round' || lineJoinRaw === 'bevel') {
    paint.strokeLineJoin = lineJoinRaw;
    hasAny = true;
  }

  const miterLimit = parseOptionalNumber(props.strokeMiterlimit ?? props['stroke-miterlimit']);
  if (miterLimit !== undefined) {
    paint.strokeMiterLimit = Math.max(1, miterLimit);
    hasAny = true;
  }

  const dashArray = parseDashArray(
    (props.strokeDasharray ?? props['stroke-dasharray']) as
      | string
      | ReadonlyArray<NumberProp>
      | number
      | undefined
  );
  if (dashArray) {
    paint.strokeDashArray = dashArray;
    hasAny = true;
  }

  const dashOffset = parseOptionalNumber(props.strokeDashoffset ?? props['stroke-dashoffset']);
  if (dashOffset !== undefined) {
    paint.strokeDashOffset = dashOffset;
    hasAny = true;
  }

  // SVG's initial `fill` is black whatever the stroke (react-native-svg renders it so too), unless
  // the shape or an ancestor sets fill (fill="none" or fill="url(#missing)" included).
  const hadExplicitFillProp = props.fill !== undefined && props.fill !== null && props.fill !== '';
  if (allowDefaultFill && !hadExplicitFillProp && paint.fill === undefined && !inheritedHasFill) {
    paint.fill = '#000000';
    hasAny = true;
  }

  return hasAny ? paint : undefined;
}

// ============================================================================
// AST Lowering Pipeline (Shared by React JSX <Svg> and <SvgXml>)
// ============================================================================

function collectGradientStops(children: Array<SvgAstNode | string>): VectorGradientStop[] {
  const stops: VectorGradientStop[] = [];
  for (const child of children) {
    if (typeof child === 'string' || child.tag !== 'stop') continue;
    const rawOffset = child.props.offset;
    const offset = clampUnit(parseUnitRatio(rawOffset, stops.length === 0 ? 0 : 1));
    const rawColor =
      (typeof child.props.stopColor === 'string' && child.props.stopColor) ||
      (typeof child.props['stop-color'] === 'string' && (child.props['stop-color'] as string)) ||
      '#000000';
    const rawOpacity = parseOptionalNumber(
      child.props.stopOpacity ?? child.props['stop-opacity']
    );
    const color =
      rawOpacity !== undefined ? applyOpacityToColor(rawColor, rawOpacity) : rawColor;
    stops.push({ offset, color });
  }
  stops.sort((a, b) => a.offset - b.offset);
  return stops;
}

function collectDefsFromNodes(
  nodes: Array<SvgAstNode | string>,
  defs: SvgDefsContext
): void {
  const vbW = defs.viewBox?.width ?? 100;
  const vbH = defs.viewBox?.height ?? 100;

  for (const item of nodes) {
    if (typeof item === 'string') continue;

    if (item.tag === 'defs' || item.tag === 'g' || item.tag === 'svg') {
      collectDefsFromNodes(item.children, defs);
      continue;
    }

    const id = typeof item.props.id === 'string' ? item.props.id.trim() : '';
    if (!id) continue;

    if (item.tag === 'linearGradient') {
      const units =
        item.props.gradientUnits === 'userSpaceOnUse'
          ? 'userSpaceOnUse'
          : 'objectBoundingBox';
      const stops = collectGradientStops(item.children);
      defs.gradients.set(id, {
        kind: 'linearGradient',
        x1: parseGradientCoord(item.props.x1, 0, units, vbW),
        y1: parseGradientCoord(item.props.y1, 0, units, vbH),
        x2: parseGradientCoord(
          item.props.x2,
          units === 'userSpaceOnUse' ? vbW : 1,
          units,
          vbW
        ),
        y2: parseGradientCoord(item.props.y2, 0, units, vbH),
        stops,
        units,
      });
    } else if (item.tag === 'radialGradient') {
      const units =
        item.props.gradientUnits === 'userSpaceOnUse'
          ? 'userSpaceOnUse'
          : 'objectBoundingBox';
      const stops = collectGradientStops(item.children);
      const defaultCenter = units === 'userSpaceOnUse' ? vbW * 0.5 : 0.5;
      const defaultCenterY = units === 'userSpaceOnUse' ? vbH * 0.5 : 0.5;
      const defaultR = units === 'userSpaceOnUse' ? Math.max(vbW, vbH) * 0.5 : 0.5;
      const rawR = item.props.r ?? item.props.rx ?? item.props.ry;
      const cx = parseGradientCoord(item.props.cx, defaultCenter, units, vbW);
      const cy = parseGradientCoord(item.props.cy, defaultCenterY, units, vbH);
      const r = parseGradientCoord(rawR, defaultR, units, Math.max(vbW, vbH));
      const fx =
        item.props.fx !== undefined
          ? parseGradientCoord(item.props.fx, cx, units, vbW)
          : undefined;
      const fy =
        item.props.fy !== undefined
          ? parseGradientCoord(item.props.fy, cy, units, vbH)
          : undefined;
      defs.gradients.set(id, {
        kind: 'radialGradient',
        cx,
        cy,
        r,
        ...(fx !== undefined ? { fx } : {}),
        ...(fy !== undefined ? { fy } : {}),
        stops,
        units,
      });
    } else if (item.tag === 'clipPath') {
      const clipOps = lowerAstChildren(item.children, defs, true, undefined);
      const clipRuleRaw = item.props.clipRule ?? item.props['clip-rule'];
      const clipRule =
        clipRuleRaw === 'evenodd' || clipRuleRaw === 'nonzero' ? clipRuleRaw : undefined;
      defs.clipPaths.set(id, { clipOps, clipRule });
    }
  }
}

function collectTextContent(nodes: Array<SvgAstNode | string>): string {
  const parts: string[] = [];
  for (const child of nodes) {
    if (typeof child === 'string') {
      parts.push(child);
    } else if (child.tag === 'tspan' || child.tag === 'text') {
      parts.push(collectTextContent(child.children));
    }
  }
  return parts.join('');
}

function wrapWithClipPathIfNeeded(
  op: VectorDrawOp,
  props: Record<string, unknown>,
  defs: SvgDefsContext
): VectorDrawOp {
  const rawClip = props.clipPath ?? props['clip-path'];
  const clipId = extractUrlRefId(rawClip);
  if (!clipId) return op;
  const clipDef = defs.clipPaths.get(clipId);
  if (!clipDef || clipDef.clipOps.length === 0) {
    // Safe fallback: ignore missing clipPath without throwing
    return op;
  }
  const clipOp: VectorClipPathOp = {
    type: 'clipPath',
    clipOps: clipDef.clipOps,
    clipRule: clipDef.clipRule,
    children: [op],
  };
  return clipOp;
}

function lowerAstNode(
  node: SvgAstNode,
  defs: SvgDefsContext,
  inheritedHasFill: boolean,
  currentColor?: string
): VectorDrawOp | null {
  const props = node.props;
  const nextColor = typeof props.color === 'string' ? props.color : currentColor;
  const opacity = parseOptionalNumber(props.opacity);

  switch (node.tag) {
    case 'defs':
    case 'linearGradient':
    case 'radialGradient':
    case 'stop':
    case 'clipPath':
      return null;

    case 'svg':
    case 'g': {
      const paint = buildPaintStyle(props, defs, inheritedHasFill, false, nextColor);
      const nextInherited =
        inheritedHasFill || paint?.fill !== undefined;
      const children = lowerAstChildren(node.children, defs, nextInherited, nextColor);
      if (children.length === 0) return null;
      const transform = parseSvgTransform(props, true);
      const groupOp: VectorGroupOp = {
        type: 'group',
        ...(transform ? { transform } : {}),
        ...(opacity !== undefined ? { opacity: clampUnit(opacity) } : {}),
        ...(paint ? { paint } : {}),
        children,
      };
      return wrapWithClipPathIfNeeded(groupOp, props, defs);
    }

    case 'path': {
      const d = typeof props.d === 'string' ? props.d.trim() : '';
      if (!d) return null;
      const paint = buildPaintStyle(props, defs, inheritedHasFill, true, nextColor);
      const transform = parseSvgTransform(props, true);
      const fillRuleRaw = props.fillRule ?? props['fill-rule'];
      const trimStart = parseOptionalNumber(props.trimStart);
      const trimEnd = parseOptionalNumber(props.trimEnd);
      const op: VectorDrawOp = {
        type: 'path',
        d,
        ...(fillRuleRaw === 'evenodd' || fillRuleRaw === 'nonzero'
          ? { fillRule: fillRuleRaw }
          : {}),
        ...(trimStart !== undefined ? { trimStart } : {}),
        ...(trimEnd !== undefined ? { trimEnd } : {}),
        ...(paint ? { paint } : {}),
        ...(transform ? { transform } : {}),
        ...(opacity !== undefined ? { opacity: clampUnit(opacity) } : {}),
      };
      return wrapWithClipPathIfNeeded(op, props, defs);
    }

    case 'rect': {
      const x = parseFiniteNumber(props.x, 0);
      const y = parseFiniteNumber(props.y, 0);
      const width = Math.max(0, parseFiniteNumber(props.width, 0));
      const height = Math.max(0, parseFiniteNumber(props.height, 0));
      if (width <= 0 || height <= 0) return null;
      const rx = parseOptionalNumber(props.rx);
      const ry = parseOptionalNumber(props.ry);
      const paint = buildPaintStyle(props, defs, inheritedHasFill, true, nextColor);
      const transform = parseSvgTransform(props, false);
      const op: VectorDrawOp = {
        type: 'rect',
        x,
        y,
        width,
        height,
        ...(rx !== undefined ? { rx } : {}),
        ...(ry !== undefined ? { ry } : {}),
        ...(paint ? { paint } : {}),
        ...(transform ? { transform } : {}),
        ...(opacity !== undefined ? { opacity: clampUnit(opacity) } : {}),
      };
      return wrapWithClipPathIfNeeded(op, props, defs);
    }

    case 'circle': {
      const cx = parseFiniteNumber(props.cx, 0);
      const cy = parseFiniteNumber(props.cy, 0);
      const r = Math.max(0, parseFiniteNumber(props.r, 0));
      if (r <= 0) return null;
      const paint = buildPaintStyle(props, defs, inheritedHasFill, true, nextColor);
      const transform = parseSvgTransform(props, true);
      const op: VectorDrawOp = {
        type: 'circle',
        cx,
        cy,
        r,
        ...(paint ? { paint } : {}),
        ...(transform ? { transform } : {}),
        ...(opacity !== undefined ? { opacity: clampUnit(opacity) } : {}),
      };
      return wrapWithClipPathIfNeeded(op, props, defs);
    }

    case 'ellipse': {
      const cx = parseFiniteNumber(props.cx, 0);
      const cy = parseFiniteNumber(props.cy, 0);
      const rx = Math.max(0, parseFiniteNumber(props.rx, 0));
      const ry = Math.max(0, parseFiniteNumber(props.ry, 0));
      if (rx <= 0 || ry <= 0) return null;
      const paint = buildPaintStyle(props, defs, inheritedHasFill, true, nextColor);
      const transform = parseSvgTransform(props, true);
      const op: VectorDrawOp = {
        type: 'ellipse',
        cx,
        cy,
        rx,
        ry,
        ...(paint ? { paint } : {}),
        ...(transform ? { transform } : {}),
        ...(opacity !== undefined ? { opacity: clampUnit(opacity) } : {}),
      };
      return wrapWithClipPathIfNeeded(op, props, defs);
    }

    case 'line': {
      const x1 = parseFiniteNumber(props.x1, 0);
      const y1 = parseFiniteNumber(props.y1, 0);
      const x2 = parseFiniteNumber(props.x2, 0);
      const y2 = parseFiniteNumber(props.y2, 0);
      const paint = buildPaintStyle(props, defs, inheritedHasFill, false, nextColor);
      const transform = parseSvgTransform(props, true);
      const op: VectorDrawOp = {
        type: 'line',
        x1,
        y1,
        x2,
        y2,
        ...(paint ? { paint } : {}),
        ...(transform ? { transform } : {}),
        ...(opacity !== undefined ? { opacity: clampUnit(opacity) } : {}),
      };
      return wrapWithClipPathIfNeeded(op, props, defs);
    }

    case 'polyline': {
      const pts = parseSvgPoints(
        props.points as string | ReadonlyArray<readonly [number, number]> | undefined
      );
      if (pts.length < 2) return null;
      const paint = buildPaintStyle(props, defs, inheritedHasFill, false, nextColor);
      const transform = parseSvgTransform(props, true);
      const op: VectorDrawOp = {
        type: 'polyline',
        points: pts,
        ...(paint ? { paint } : {}),
        ...(transform ? { transform } : {}),
        ...(opacity !== undefined ? { opacity: clampUnit(opacity) } : {}),
      };
      return wrapWithClipPathIfNeeded(op, props, defs);
    }

    case 'polygon': {
      const pts = parseSvgPoints(
        props.points as string | ReadonlyArray<readonly [number, number]> | undefined
      );
      if (pts.length < 2) return null;
      const paint = buildPaintStyle(props, defs, inheritedHasFill, true, nextColor);
      const transform = parseSvgTransform(props, true);
      const fillRuleRaw = props.fillRule ?? props['fill-rule'];
      const op: VectorDrawOp = {
        type: 'polygon',
        points: pts,
        ...(fillRuleRaw === 'evenodd' || fillRuleRaw === 'nonzero'
          ? { fillRule: fillRuleRaw }
          : {}),
        ...(paint ? { paint } : {}),
        ...(transform ? { transform } : {}),
        ...(opacity !== undefined ? { opacity: clampUnit(opacity) } : {}),
      };
      return wrapWithClipPathIfNeeded(op, props, defs);
    }

    case 'text':
    case 'tspan': {
      const x = parseFiniteNumber(props.x, 0) + parseFiniteNumber(props.dx, 0);
      const y = parseFiniteNumber(props.y, 0) + parseFiniteNumber(props.dy, 0);
      const paint = buildPaintStyle(props, defs, inheritedHasFill, true, nextColor);
      const transform = parseSvgTransform(props, false);
      const fontSize = parseOptionalNumber(props.fontSize ?? props['font-size']);
      const fontFamily =
        typeof props.fontFamily === 'string'
          ? props.fontFamily
          : typeof props['font-family'] === 'string'
            ? (props['font-family'] as string)
            : undefined;
      const fontWeight = (props.fontWeight ?? props['font-weight']) as
        | string
        | number
        | undefined;
      const textAnchorRaw = props.textAnchor ?? props['text-anchor'];
      const textAnchor =
        textAnchorRaw === 'start' || textAnchorRaw === 'middle' || textAnchorRaw === 'end'
          ? textAnchorRaw
          : undefined;

      // If <Text> contains positioned <TSpan> children with distinct x/y/fill/fontSize, emit a group of text ops
      const hasPositionedTSpans = node.children.some(
        (c) =>
          typeof c !== 'string' &&
          c.tag === 'tspan' &&
          (c.props.x !== undefined ||
            c.props.y !== undefined ||
            c.props.dx !== undefined ||
            c.props.dy !== undefined ||
            c.props.fill !== undefined ||
            c.props.fontSize !== undefined)
      );

      if (node.tag === 'text' && hasPositionedTSpans) {
        const subOps: VectorDrawOp[] = [];
        let cursorX = x;
        let cursorY = y;
        for (const child of node.children) {
          if (typeof child === 'string') {
            if (!child) continue;
            subOps.push({
              type: 'text',
              x: cursorX,
              y: cursorY,
              text: child,
              ...(fontSize !== undefined ? { fontSize } : {}),
              ...(fontFamily ? { fontFamily } : {}),
              ...(fontWeight !== undefined ? { fontWeight } : {}),
              ...(textAnchor ? { textAnchor } : {}),
              ...(paint ? { paint } : {}),
            });
          } else if (child.tag === 'tspan') {
            const spanX =
              (child.props.x !== undefined ? parseFiniteNumber(child.props.x, cursorX) : cursorX) +
              parseFiniteNumber(child.props.dx, 0);
            const spanY =
              (child.props.y !== undefined ? parseFiniteNumber(child.props.y, cursorY) : cursorY) +
              parseFiniteNumber(child.props.dy, 0);
            cursorX = spanX;
            cursorY = spanY;
            const spanText = collectTextContent(child.children);
            if (!spanText) continue;
            const spanPaint = buildPaintStyle(
              child.props,
              defs,
              paint?.fill !== undefined || inheritedHasFill,
              false,
              nextColor
            );
            const mergedSpanPaint =
              paint || spanPaint ? { ...(paint ?? {}), ...(spanPaint ?? {}) } : undefined;
            const spanFontSize =
              parseOptionalNumber(child.props.fontSize ?? child.props['font-size']) ?? fontSize;
            const spanFontFamily =
              (typeof child.props.fontFamily === 'string' ? child.props.fontFamily : undefined) ??
              (typeof child.props['font-family'] === 'string'
                ? (child.props['font-family'] as string)
                : undefined) ??
              fontFamily;
            const spanFontWeight =
              (child.props.fontWeight ?? child.props['font-weight'] ?? fontWeight) as
                | string
                | number
                | undefined;
            subOps.push({
              type: 'text',
              x: spanX,
              y: spanY,
              text: spanText,
              ...(spanFontSize !== undefined ? { fontSize: spanFontSize } : {}),
              ...(spanFontFamily ? { fontFamily: spanFontFamily } : {}),
              ...(spanFontWeight !== undefined ? { fontWeight: spanFontWeight } : {}),
              ...(textAnchor ? { textAnchor } : {}),
              ...(mergedSpanPaint ? { paint: mergedSpanPaint } : {}),
            });
          }
        }
        if (subOps.length === 0) return null;
        const groupOp: VectorGroupOp = {
          type: 'group',
          ...(transform ? { transform } : {}),
          ...(opacity !== undefined ? { opacity: clampUnit(opacity) } : {}),
          children: subOps,
        };
        return wrapWithClipPathIfNeeded(groupOp, props, defs);
      }

      const textContent = collectTextContent(node.children);
      if (!textContent) return null;
      const op: VectorTextOp = {
        type: 'text',
        x,
        y,
        text: textContent,
        ...(fontSize !== undefined ? { fontSize } : {}),
        ...(fontFamily ? { fontFamily } : {}),
        ...(fontWeight !== undefined ? { fontWeight } : {}),
        ...(textAnchor ? { textAnchor } : {}),
        ...(paint ? { paint } : {}),
        ...(transform ? { transform } : {}),
        ...(opacity !== undefined ? { opacity: clampUnit(opacity) } : {}),
      };
      return wrapWithClipPathIfNeeded(op, props, defs);
    }

    default:
      return null;
  }
}

function lowerAstChildren(
  children: Array<SvgAstNode | string>,
  defs: SvgDefsContext,
  inheritedHasFill: boolean,
  currentColor?: string
): VectorDrawOp[] {
  const ops: VectorDrawOp[] = [];
  for (const child of children) {
    if (typeof child === 'string') continue;
    const lowered = lowerAstNode(child, defs, inheritedHasFill, currentColor);
    if (lowered) {
      ops.push(lowered);
    }
  }
  return ops;
}

function lowerAstRootToVectorDrawList(
  rootProps: Record<string, unknown>,
  children: Array<SvgAstNode | string>
): VectorDrawList {
  const viewBox = parseViewBox(rootProps.viewBox as string | VectorViewBox | undefined);
  const defs: SvgDefsContext = {
    gradients: new Map(),
    clipPaths: new Map(),
    viewBox,
  };

  collectDefsFromNodes(children, defs);

  const rootColor = typeof rootProps.color === 'string' ? rootProps.color : undefined;
  const rootPaint = buildPaintStyle(rootProps, defs, false, false, rootColor);
  const rootHasPaint = Boolean(rootPaint?.fill !== undefined || rootPaint?.stroke !== undefined);

  let ops = lowerAstChildren(children, defs, rootHasPaint, rootColor);

  if (rootPaint && ops.length > 0) {
    ops = [
      {
        type: 'group',
        paint: rootPaint,
        children: ops,
      },
    ];
  }

  return normalizeVectorDrawList({
    ...(viewBox ? { viewBox } : {}),
    ops,
  });
}

// ============================================================================
// React Element Tree -> SvgAstNode Conversion
// ============================================================================

const TAG_NAME_LOOKUP: Record<string, SvgElementTag> = {
  svg: 'svg',
  path: 'path',
  rect: 'rect',
  circle: 'circle',
  ellipse: 'ellipse',
  line: 'line',
  polyline: 'polyline',
  polygon: 'polygon',
  g: 'g',
  defs: 'defs',
  lineargradient: 'linearGradient',
  radialgradient: 'radialGradient',
  stop: 'stop',
  clippath: 'clipPath',
  text: 'text',
  tspan: 'tspan',
};

function resolveReactElementSvgTag(type: unknown): SvgElementTag | null {
  if (typeof type === 'string') {
    return TAG_NAME_LOOKUP[type.toLowerCase()] ?? null;
  }
  if (typeof type === 'function' || (typeof type === 'object' && type !== null)) {
    const tagged = (type as { [SVG_TAG_SYMBOL]?: SvgElementTag })[SVG_TAG_SYMBOL];
    if (tagged) return tagged;
    const displayName = (type as { displayName?: string; name?: string }).displayName ??
      (type as { name?: string }).name;
    if (typeof displayName === 'string') {
      const normalized = displayName.replace(/^RNSVG/i, '').toLowerCase();
      if (normalized in TAG_NAME_LOOKUP) {
        return TAG_NAME_LOOKUP[normalized]!;
      }
    }
  }
  return null;
}

function reactChildrenToAst(node: ReactNode): Array<SvgAstNode | string> {
  if (node === null || node === undefined || typeof node === 'boolean') {
    return [];
  }
  if (typeof node === 'string' || typeof node === 'number') {
    return [String(node)];
  }
  if (Array.isArray(node)) {
    const out: Array<SvgAstNode | string> = [];
    for (const item of node) {
      out.push(...reactChildrenToAst(item));
    }
    return out;
  }
  if (React.isValidElement(node)) {
    const el = node as React.ReactElement<Record<string, unknown>>;
    if (el.type === React.Fragment) {
      return reactChildrenToAst(el.props.children as ReactNode);
    }
    const tag = resolveReactElementSvgTag(el.type);
    if (tag) {
      const props = (el.props ?? {}) as Record<string, unknown>;
      return [
        {
          tag,
          props,
          children: reactChildrenToAst(props.children as ReactNode),
        },
      ];
    }
    // Support user-defined stateless functional components returning SVG primitives inside <Svg>
    if (typeof el.type === 'function') {
      try {
        const rendered = (el.type as (p: Record<string, unknown>) => ReactNode)(el.props ?? {});
        return reactChildrenToAst(rendered);
      } catch {
        return [];
      }
    }
  }
  return [];
}

export function lowerSvgReactTreeToVectorDrawList(
  rootProps: Record<string, unknown>,
  children: ReactNode
): VectorDrawList {
  const astChildren = reactChildrenToAst(children);
  return lowerAstRootToVectorDrawList(rootProps, astChildren);
}

// ============================================================================
// Lightweight SVG XML Parser -> VectorDrawList
// ============================================================================

const XML_ATTR_TO_CAMEL: Record<string, string> = {
  'fill-opacity': 'fillOpacity',
  'fill-rule': 'fillRule',
  'stroke-opacity': 'strokeOpacity',
  'stroke-width': 'strokeWidth',
  'stroke-linecap': 'strokeLinecap',
  'stroke-linejoin': 'strokeLinejoin',
  'stroke-miterlimit': 'strokeMiterlimit',
  'stroke-dasharray': 'strokeDasharray',
  'stroke-dashoffset': 'strokeDashoffset',
  'stop-color': 'stopColor',
  'stop-opacity': 'stopOpacity',
  'clip-path': 'clipPath',
  'clip-rule': 'clipRule',
  'font-size': 'fontSize',
  'font-family': 'fontFamily',
  'font-weight': 'fontWeight',
  'text-anchor': 'textAnchor',
  'gradient-units': 'gradientUnits',
  gradientunits: 'gradientUnits',
  viewbox: 'viewBox',
};

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, dec) => String.fromCharCode(Number.parseInt(dec, 10)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => String.fromCharCode(Number.parseInt(hex, 16)))
    .replace(/&amp;/g, '&');
}

function parseInlineCssStyle(styleStr: string, target: Record<string, unknown>): void {
  const decls = styleStr.split(';');
  for (const decl of decls) {
    const colonIdx = decl.indexOf(':');
    if (colonIdx <= 0) continue;
    const rawKey = decl.slice(0, colonIdx).trim().toLowerCase();
    const rawVal = decl.slice(colonIdx + 1).trim();
    if (!rawKey || !rawVal) continue;
    const mappedKey = XML_ATTR_TO_CAMEL[rawKey] ?? rawKey;
    if (target[mappedKey] === undefined) {
      target[mappedKey] = rawVal;
    }
  }
}

function parseXmlAttributes(attrStr: string): Record<string, unknown> {
  const attrs: Record<string, unknown> = {};
  const attrRegex = /([a-zA-Z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;
  let match: RegExpExecArray | null;
  let inlineStyle: string | undefined;

  while ((match = attrRegex.exec(attrStr)) !== null) {
    const rawName = match[1]!;
    const rawValue = decodeXmlEntities(match[2] ?? match[3] ?? match[4] ?? '');
    if (rawName === 'style') {
      inlineStyle = rawValue;
      continue;
    }
    const lower = rawName.toLowerCase();
    const mapped = XML_ATTR_TO_CAMEL[lower] ?? rawName;
    attrs[mapped] = rawValue;
  }

  if (inlineStyle) {
    parseInlineCssStyle(inlineStyle, attrs);
  }

  return attrs;
}

export interface ParsedSvgXmlResult {
  drawList: VectorDrawList;
  width?: number;
  height?: number;
  viewBox?: VectorViewBox;
}

export function parseSvgXml(
  xml: string | null | undefined,
  overrideProps?: Record<string, unknown>
): ParsedSvgXmlResult {
  if (typeof xml !== 'string' || xml.trim().length === 0) {
    return { drawList: { ops: [] } };
  }

  // Strip XML declarations, DOCTYPE, comments, and unwrap CDATA
  const cleaned = xml
    .replace(/<\?[\s\S]*?\?>/g, '')
    .replace(/<!DOCTYPE[\s\S]*?>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');

  const rootContainer: SvgAstNode = { tag: 'svg', props: {}, children: [] };
  const stack: Array<{ node: SvgAstNode | null; rawTag: string }> = [
    { node: rootContainer, rawTag: '__root__' },
  ];

  const tokenRegex = /<\/?([a-zA-Z_][\w:.-]*)([^>]*?)(\/?)>|([^<]+)/g;
  let match: RegExpExecArray | null;

  while ((match = tokenRegex.exec(cleaned)) !== null) {
    const textContent = match[4];
    if (textContent !== undefined) {
      const top = stack[stack.length - 1]?.node;
      if (top && (top.tag === 'text' || top.tag === 'tspan')) {
        const decoded = decodeXmlEntities(textContent);
        if (decoded.length > 0) {
          top.children.push(decoded);
        }
      }
      continue;
    }

    const fullToken = match[0]!;
    const rawTag = match[1]!;
    const attrPart = match[2] ?? '';
    const isSelfClosing = match[3] === '/';
    const isClosing = fullToken.startsWith('</');
    const localTag = rawTag.includes(':') ? rawTag.split(':').pop()! : rawTag;
    const normalizedTag = TAG_NAME_LOOKUP[localTag.toLowerCase()] ?? null;

    if (isClosing) {
      for (let i = stack.length - 1; i >= 1; i--) {
        if (stack[i]!.rawTag.toLowerCase() === localTag.toLowerCase()) {
          stack.length = i;
          break;
        }
      }
      continue;
    }

    const attrs = parseXmlAttributes(attrPart);
    const parentNode = stack[stack.length - 1]?.node ?? null;

    if (normalizedTag) {
      const astNode: SvgAstNode = {
        tag: normalizedTag,
        props: attrs,
        children: [],
      };
      if (parentNode) {
        parentNode.children.push(astNode);
      }
      if (!isSelfClosing) {
        stack.push({ node: astNode, rawTag: localTag });
      }
    } else if (!isSelfClosing) {
      // Unknown SVG tag (e.g. <title>, <desc>, <metadata>): push null frame to ignore its subtree
      stack.push({ node: null, rawTag: localTag });
    }
  }

  // Locate top-level <svg> element if present
  const svgRoot = rootContainer.children.find(
    (c): c is SvgAstNode => typeof c !== 'string' && c.tag === 'svg'
  );

  const effectiveProps: Record<string, unknown> = {
    ...(svgRoot?.props ?? {}),
    ...(overrideProps ?? {}),
  };
  const effectiveChildren = svgRoot ? svgRoot.children : rootContainer.children;

  const drawList = lowerAstRootToVectorDrawList(effectiveProps, effectiveChildren);
  const width = parseOptionalNumber(effectiveProps.width);
  const height = parseOptionalNumber(effectiveProps.height);

  return {
    drawList,
    width,
    height,
    viewBox: drawList.viewBox,
  };
}

export function parseSvgXmlToVectorDrawList(
  xml: string | null | undefined,
  overrideProps?: Record<string, unknown>
): VectorDrawList {
  return parseSvgXml(xml, overrideProps).drawList;
}

// ============================================================================
// React Components
// ============================================================================

function hasStyleKey(style: unknown, key: string): boolean {
  if (Array.isArray(style)) return style.some((s) => hasStyleKey(s, key));
  return !!style && typeof style === 'object' && (style as Record<string, unknown>)[key] !== undefined;
}

function resolveSvgContainerStyle(
  props: SvgProps,
  fallbackWidth?: number,
  fallbackHeight?: number,
  viewBox?: VectorViewBox
): Record<string, unknown> {
  const baseStyle: Record<string, unknown> = {};
  const w = parseOptionalNumber(props.width) ?? fallbackWidth ?? viewBox?.width;
  const h = parseOptionalNumber(props.height) ?? fallbackHeight ?? viewBox?.height;
  if (w !== undefined && w > 0) baseStyle.width = w;
  if (h !== undefined && h > 0) baseStyle.height = h;
  const opacity = parseOptionalNumber(props.opacity);
  if (opacity !== undefined) baseStyle.opacity = clampUnit(opacity);

  if (props.style && typeof props.style === 'object') {
    if (Array.isArray(props.style)) {
      for (const item of props.style) {
        if (item && typeof item === 'object') {
          Object.assign(baseStyle, item);
        }
      }
    } else {
      Object.assign(baseStyle, props.style);
    }
  }

  return baseStyle;
}

export const Svg: TaggedSvgComponent<SvgProps> = (props: SvgProps) => {
  const vectorDrawList = lowerSvgReactTreeToVectorDrawList(
    props as Record<string, unknown>,
    props.children
  );
  const style = resolveSvgContainerStyle(props, undefined, undefined, vectorDrawList.viewBox);
  // react-native-svg's Svg: `if (width === undefined && height === undefined) width = height = '100%'`
  // (props and style merged).
  const sized = (key: 'width' | 'height') => props[key] !== undefined || hasStyleKey(props.style, key);
  if (!sized('width') && !sized('height')) {
    style.width = '100%';
    style.height = '100%';
  }

  return React.createElement('View', {
    testID: props.testID,
    accessibilityLabel: props.accessibilityLabel ?? props.title,
    accessibilityRole: props.accessibilityRole ?? 'image',
    onPress: props.onPress,
    style,
    vectorDrawList,
  });
};
Svg.displayName = 'Svg';
Svg[SVG_TAG_SYMBOL] = 'svg';

export const SvgXml: React.FC<SvgXmlProps> = (props: SvgXmlProps) => {
  const overrideMerged: Record<string, unknown> = {
    ...(props.override ?? {}),
  };
  if (props.fill !== undefined) overrideMerged.fill = props.fill;
  if (props.stroke !== undefined) overrideMerged.stroke = props.stroke;
  if (props.color !== undefined) overrideMerged.color = props.color;
  if (props.viewBox !== undefined) overrideMerged.viewBox = props.viewBox;

  const parsed = parseSvgXml(props.xml, overrideMerged);
  const style = resolveSvgContainerStyle(props, parsed.width, parsed.height, parsed.viewBox);

  return React.createElement('View', {
    testID: props.testID,
    accessibilityLabel: props.accessibilityLabel ?? props.title,
    accessibilityRole: props.accessibilityRole ?? 'image',
    onPress: props.onPress,
    style,
    vectorDrawList: parsed.drawList,
  });
};
SvgXml.displayName = 'SvgXml';

export const Path = createSvgPrimitiveComponent<PathProps>('path', 'Path');
export const Rect = createSvgPrimitiveComponent<RectProps>('rect', 'Rect');
export const Circle = createSvgPrimitiveComponent<CircleProps>('circle', 'Circle');
export const Ellipse = createSvgPrimitiveComponent<EllipseProps>('ellipse', 'Ellipse');
export const Line = createSvgPrimitiveComponent<LineProps>('line', 'Line');
export const Polyline = createSvgPrimitiveComponent<PolylineProps>('polyline', 'Polyline');
export const Polygon = createSvgPrimitiveComponent<PolygonProps>('polygon', 'Polygon');
export const G = createSvgPrimitiveComponent<GProps>('g', 'G');
export const Defs = createSvgPrimitiveComponent<DefsProps>('defs', 'Defs');
export const LinearGradient = createSvgPrimitiveComponent<LinearGradientProps>(
  'linearGradient',
  'LinearGradient'
);
export const RadialGradient = createSvgPrimitiveComponent<RadialGradientProps>(
  'radialGradient',
  'RadialGradient'
);
export const Stop = createSvgPrimitiveComponent<StopProps>('stop', 'Stop');
export const ClipPath = createSvgPrimitiveComponent<ClipPathProps>('clipPath', 'ClipPath');
export const Text = createSvgPrimitiveComponent<TextProps>('text', 'Text');
export const TSpan = createSvgPrimitiveComponent<TSpanProps>('tspan', 'TSpan');

export default Svg;
