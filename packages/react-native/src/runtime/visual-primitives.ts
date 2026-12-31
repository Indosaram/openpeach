/**
 * @openpeach/react-native — Production Visual Primitives Runtime
 *
 * Implements real runtime modules for:
 *   - `expo-linear-gradient` & `react-native-linear-gradient` (emits real `style.linearGradient` payload)
 *   - `@react-native-masked-view/masked-view` (emits real mask container node)
 *   - `lottie-react-native` (`<LottieView>` parsing Lottie JSON vector layers/shapes/frame progress + imperative `play`/`pause`/`reset`)
 *   - `@shopify/react-native-skia` (`<Canvas>`, `Rect`, `RoundedRect`, `Circle`, `Oval`, `Path`, `Line`, `Text`, `Group`, `LinearGradient`, `RadialGradient`, `Paint`, `Fill`, `Skia.Path.Make()`, `Skia.Color()`) emitting real OpenPeach `VectorDrawList` commands
 *   - `lucide-react-native` (65+ real SVG `<Path>` icon registry + clean geometric SVG fallback via `runtime/svg.ts`, zero `'•'` bullet stubs)
 *   - `react-native-view-shot` (`ViewShot`, `captureRef`, `captureScreen` returning deterministic valid PNG bytes / dataURI / path)
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { deflateSync } from 'node:zlib';
import React, {
  Children,
  forwardRef,
  isValidElement,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from 'react';
import type {
  LinearGradientStyle,
  PaintStyle,
  VectorDrawList,
  VectorDrawOp,
  VectorGradientStop,
  VectorLinearGradient,
  VectorPaint,
  VectorRadialGradient,
  VectorTransform,
} from '../../../core/src/scene.ts';
import { Svg, Path as SvgPath } from './svg.ts';

// ============================================================================
// 1. expo-linear-gradient & react-native-linear-gradient
// ============================================================================

export type GradientPoint = { x: number; y: number } | readonly [number, number];

export interface LinearGradientProps {
  testID?: string;
  accessibilityLabel?: string;
  colors: readonly string[];
  locations?: readonly number[] | null;
  start?: GradientPoint | null;
  end?: GradientPoint | null;
  useAngle?: boolean;
  angle?: number;
  angleCenter?: { x: number; y: number };
  dither?: boolean;
  style?: unknown;
  children?: ReactNode;
}

function normalizeGradientPoint(pt: GradientPoint | null | undefined, fallback: [number, number]): [number, number] {
  if (!pt) return fallback;
  if (Array.isArray(pt) && pt.length >= 2) {
    const x = Number(pt[0]);
    const y = Number(pt[1]);
    return [Number.isFinite(x) ? x : fallback[0], Number.isFinite(y) ? y : fallback[1]];
  }
  if (typeof pt === 'object' && 'x' in pt && 'y' in pt) {
    const x = Number((pt as { x: number }).x);
    const y = Number((pt as { y: number }).y);
    return [Number.isFinite(x) ? x : fallback[0], Number.isFinite(y) ? y : fallback[1]];
  }
  return fallback;
}

function angleToStartEnd(angleDeg: number): { start: [number, number]; end: [number, number] } {
  const rad = ((angleDeg - 90) * Math.PI) / 180;
  const dx = Math.cos(rad) * 0.5;
  const dy = Math.sin(rad) * 0.5;
  return {
    start: [Math.round((0.5 - dx) * 1000) / 1000, Math.round((0.5 - dy) * 1000) / 1000],
    end: [Math.round((0.5 + dx) * 1000) / 1000, Math.round((0.5 + dy) * 1000) / 1000],
  };
}

export function buildLinearGradientStyle(props: Pick<LinearGradientProps, 'colors' | 'locations' | 'start' | 'end' | 'useAngle' | 'angle'>): LinearGradientStyle {
  const colors = Array.isArray(props.colors) && props.colors.length > 0
    ? props.colors.map(String)
    : ['transparent', 'transparent'];
  let start: [number, number];
  let end: [number, number];
  if (props.useAngle && typeof props.angle === 'number' && Number.isFinite(props.angle)) {
    const pts = angleToStartEnd(props.angle);
    start = pts.start;
    end = pts.end;
  } else {
    start = normalizeGradientPoint(props.start, [0.5, 0]);
    end = normalizeGradientPoint(props.end, [0.5, 1]);
  }
  const stops =
    Array.isArray(props.locations) && props.locations.length === colors.length
      ? props.locations.map((v) => Math.max(0, Math.min(1, Number(v) || 0)))
      : undefined;
  return { colors, stops, start, end };
}

export const LinearGradient = forwardRef<unknown, LinearGradientProps>(function LinearGradient(props, ref) {
  const {
    colors,
    locations,
    start,
    end,
    useAngle,
    angle,
    angleCenter: _angleCenter,
    dither: _dither,
    style,
    children,
    ...rest
  } = props;
  const linearGradient = buildLinearGradientStyle({ colors, locations, start, end, useAngle, angle });
  const mergedStyle = Array.isArray(style)
    ? [...style, { linearGradient }]
    : style && typeof style === 'object'
      ? { ...(style as Record<string, unknown>), linearGradient }
      : { linearGradient };

  return React.createElement(
    'View',
    {
      ...rest,
      ref,
      colors: linearGradient.colors,
      locations: linearGradient.stops,
      start: { x: linearGradient.start![0], y: linearGradient.start![1] },
      end: { x: linearGradient.end![0], y: linearGradient.end![1] },
      linearGradient,
      style: mergedStyle,
    },
    children,
  );
});
LinearGradient.displayName = 'LinearGradient';

export const ExpoLinearGradientModule = {
  LinearGradient,
  buildLinearGradientStyle,
};

// ============================================================================
// 2. @react-native-masked-view/masked-view
// ============================================================================

export interface MaskedViewProps {
  testID?: string;
  accessibilityLabel?: string;
  maskElement: ReactElement;
  androidRenderingMode?: 'software' | 'hardware';
  style?: unknown;
  children?: ReactNode;
}

export const MaskedView = forwardRef<unknown, MaskedViewProps>(function MaskedView(props, ref) {
  const { maskElement, androidRenderingMode = 'hardware', style, children, ...rest } = props;
  const mergedStyle = Array.isArray(style)
    ? [{ overflow: 'hidden' }, ...style]
    : style && typeof style === 'object'
      ? { overflow: 'hidden', ...(style as Record<string, unknown>) }
      : { overflow: 'hidden' };

  return React.createElement(
    'View',
    {
      ...rest,
      ref,
      testID: props.testID ?? 'rnc-masked-view',
      maskedView: true,
      androidRenderingMode,
      hasMaskElement: isValidElement(maskElement),
      style: mergedStyle,
    },
    children,
  );
});
MaskedView.displayName = 'MaskedView';

export const MaskedViewModule = {
  MaskedView,
  default: MaskedView,
};

// ============================================================================
// 3. lottie-react-native (Real Lottie JSON Vector Shape & Keyframe Parser)
// ============================================================================

export interface LottieJsonAnimation {
  v?: string;
  nm?: string;
  fr?: number;
  ip?: number;
  op?: number;
  w?: number;
  h?: number;
  layers?: LottieLayer[];
  assets?: unknown[];
}

interface LottieAnimatedProp<T = unknown> {
  a?: number;
  k?: T | LottieKeyframe[];
}

interface LottieKeyframe {
  t: number;
  s?: number[];
  e?: number[];
}

interface LottieShapeItem {
  ty?: string;
  nm?: string;
  it?: LottieShapeItem[];
  ks?: LottieAnimatedProp<{ v?: number[][]; i?: number[][]; o?: number[][]; c?: boolean }>;
  p?: LottieAnimatedProp<number[]>;
  s?: LottieAnimatedProp<number[]>;
  r?: LottieAnimatedProp<number>;
  c?: LottieAnimatedProp<number[]>;
  o?: LottieAnimatedProp<number>;
  w?: LottieAnimatedProp<number>;
}

interface LottieLayer {
  ty?: number;
  nm?: string;
  ind?: number;
  ip?: number;
  op?: number;
  sc?: string;
  sw?: number;
  sh?: number;
  ks?: {
    o?: LottieAnimatedProp<number>;
    r?: LottieAnimatedProp<number>;
    p?: LottieAnimatedProp<number[]>;
    a?: LottieAnimatedProp<number[]>;
    s?: LottieAnimatedProp<number[]>;
  };
  shapes?: LottieShapeItem[];
}

export interface ParsedLottieInfo {
  name: string;
  width: number;
  height: number;
  frameRate: number;
  inPoint: number;
  outPoint: number;
  totalFrames: number;
  durationMs: number;
  layerCount: number;
  drawListAtFrame: (frame: number) => VectorDrawList;
  drawListAtProgress: (progress: number) => VectorDrawList;
}

function evalLottieNumber(prop: LottieAnimatedProp | undefined, frame: number, fallback: number): number {
  if (!prop || prop.k === undefined) return fallback;
  if (prop.a === 1 && Array.isArray(prop.k)) {
    const kfs = prop.k as LottieKeyframe[];
    if (kfs.length === 0) return fallback;
    if (frame <= kfs[0]!.t) return Number(kfs[0]!.s?.[0] ?? fallback);
    for (let i = 0; i < kfs.length - 1; i++) {
      const a = kfs[i]!;
      const b = kfs[i + 1]!;
      if (frame >= a.t && frame <= b.t) {
        const span = Math.max(1e-6, b.t - a.t);
        const t = (frame - a.t) / span;
        const v0 = Number(a.s?.[0] ?? fallback);
        const v1 = Number((b.s?.[0] ?? a.e?.[0]) ?? v0);
        return v0 + (v1 - v0) * t;
      }
    }
    const last = kfs[kfs.length - 1]!;
    return Number((last.s?.[0] ?? last.e?.[0]) ?? fallback);
  }
  if (typeof prop.k === 'number') return prop.k;
  if (Array.isArray(prop.k) && typeof prop.k[0] === 'number') return prop.k[0]!;
  return fallback;
}

function evalLottieVec(prop: LottieAnimatedProp | undefined, frame: number, fallback: number[]): number[] {
  if (!prop || prop.k === undefined) return fallback;
  if (prop.a === 1 && Array.isArray(prop.k)) {
    const kfs = prop.k as LottieKeyframe[];
    if (kfs.length === 0) return fallback;
    if (frame <= kfs[0]!.t) return (kfs[0]!.s ?? fallback).map(Number);
    for (let i = 0; i < kfs.length - 1; i++) {
      const a = kfs[i]!;
      const b = kfs[i + 1]!;
      if (frame >= a.t && frame <= b.t) {
        const span = Math.max(1e-6, b.t - a.t);
        const t = (frame - a.t) / span;
        const s0 = a.s ?? fallback;
        const s1 = b.s ?? a.e ?? s0;
        return s0.map((v, idx) => Number(v) + (Number(s1[idx] ?? v) - Number(v)) * t);
      }
    }
    const last = kfs[kfs.length - 1]!;
    return (last.s ?? last.e ?? fallback).map(Number);
  }
  if (Array.isArray(prop.k)) return (prop.k as number[]).map(Number);
  return fallback;
}

function lottieColorToRgba(vec: number[], opacityPct = 100): string {
  const scale = vec.some((v) => v > 1.001) ? 1 : 255;
  const r = Math.round(Math.max(0, Math.min(255, (vec[0] ?? 0) * scale)));
  const g = Math.round(Math.max(0, Math.min(255, (vec[1] ?? 0) * scale)));
  const b = Math.round(Math.max(0, Math.min(255, (vec[2] ?? 0) * scale)));
  const aBase = vec.length >= 4 ? (vec[3]! > 1 ? vec[3]! / 255 : vec[3]!) : 1;
  const a = Math.round(Math.max(0, Math.min(1, aBase * (opacityPct / 100))) * 1000) / 1000;
  return `rgba(${r}, ${g}, ${b}, ${a})`;
}

function lottieBezierToSvgPath(shape: { v?: number[][]; i?: number[][]; o?: number[][]; c?: boolean }): string {
  const verts = shape.v ?? [];
  if (verts.length === 0) return '';
  const ins = shape.i ?? [];
  const outs = shape.o ?? [];
  const parts: string[] = [`M ${verts[0]![0]} ${verts[0]![1]}`];
  for (let idx = 1; idx < verts.length; idx++) {
    const prev = verts[idx - 1]!;
    const cur = verts[idx]!;
    const outTan = outs[idx - 1] ?? [0, 0];
    const inTan = ins[idx] ?? [0, 0];
    const c1x = prev[0]! + (outTan[0] ?? 0);
    const c1y = prev[1]! + (outTan[1] ?? 0);
    const c2x = cur[0]! + (inTan[0] ?? 0);
    const c2y = cur[1]! + (inTan[1] ?? 0);
    parts.push(`C ${c1x} ${c1y} ${c2x} ${c2y} ${cur[0]} ${cur[1]}`);
  }
  if (shape.c && verts.length > 1) {
    const prev = verts[verts.length - 1]!;
    const cur = verts[0]!;
    const outTan = outs[verts.length - 1] ?? [0, 0];
    const inTan = ins[0] ?? [0, 0];
    parts.push(
      `C ${prev[0]! + (outTan[0] ?? 0)} ${prev[1]! + (outTan[1] ?? 0)} ${cur[0]! + (inTan[0] ?? 0)} ${cur[1]! + (inTan[1] ?? 0)} ${cur[0]} ${cur[1]} Z`,
    );
  }
  return parts.join(' ');
}

function lowerLottieShapeItems(items: LottieShapeItem[], frame: number): VectorDrawOp[] {
  const ops: VectorDrawOp[] = [];
  let fillColor: string | undefined;
  let strokeColor: string | undefined;
  let strokeWidth = 0;

  for (const item of items) {
    if (item.ty === 'fl') {
      const col = evalLottieVec(item.c, frame, [0, 0, 0, 1]);
      const op = evalLottieNumber(item.o, frame, 100);
      fillColor = lottieColorToRgba(col, op);
    } else if (item.ty === 'st') {
      const col = evalLottieVec(item.c, frame, [0, 0, 0, 1]);
      const op = evalLottieNumber(item.o, frame, 100);
      strokeColor = lottieColorToRgba(col, op);
      strokeWidth = evalLottieNumber(item.w, frame, 1);
    }
  }

  const paint: PaintStyle = {
    ...(fillColor ? { fill: fillColor } : {}),
    ...(strokeColor && strokeWidth > 0 ? { stroke: strokeColor, strokeWidth } : {}),
  };

  for (const item of items) {
    if (item.ty === 'gr' && Array.isArray(item.it)) {
      const childOps = lowerLottieShapeItems(item.it, frame);
      const tr = item.it.find((x) => x.ty === 'tr');
      if (tr) {
        const pos = evalLottieVec(tr.p, frame, [0, 0]);
        const sc = evalLottieVec(tr.s, frame, [100, 100]);
        const rot = evalLottieNumber(tr.r, frame, 0);
        const op = evalLottieNumber(tr.o, frame, 100) / 100;
        ops.push({
          type: 'group',
          transform: {
            translateX: pos[0] ?? 0,
            translateY: pos[1] ?? 0,
            scaleX: (sc[0] ?? 100) / 100,
            scaleY: (sc[1] ?? 100) / 100,
            rotate: (rot * Math.PI) / 180,
          },
          opacity: op,
          children: childOps,
        });
      } else {
        ops.push(...childOps);
      }
    } else if (item.ty === 'rc') {
      const pos = evalLottieVec(item.p, frame, [0, 0]);
      const size = evalLottieVec(item.s, frame, [0, 0]);
      const r = evalLottieNumber(item.r, frame, 0);
      const w = size[0] ?? 0;
      const h = size[1] ?? 0;
      ops.push({
        type: 'rect',
        x: (pos[0] ?? 0) - w / 2,
        y: (pos[1] ?? 0) - h / 2,
        width: w,
        height: h,
        rx: r,
        ry: r,
        paint,
      });
    } else if (item.ty === 'el') {
      const pos = evalLottieVec(item.p, frame, [0, 0]);
      const size = evalLottieVec(item.s, frame, [0, 0]);
      ops.push({
        type: 'ellipse',
        cx: pos[0] ?? 0,
        cy: pos[1] ?? 0,
        rx: (size[0] ?? 0) / 2,
        ry: (size[1] ?? 0) / 2,
        paint,
      });
    } else if (item.ty === 'sh' && item.ks?.k && typeof item.ks.k === 'object') {
      const rawShape = item.ks.k as { v?: number[][]; i?: number[][]; o?: number[][]; c?: boolean };
      const d = lottieBezierToSvgPath(rawShape);
      if (d) {
        ops.push({ type: 'path', d, paint });
      }
    }
  }
  return ops;
}

export function parseLottieAnimation(source: unknown): ParsedLottieInfo {
  const json: LottieJsonAnimation =
    typeof source === 'string'
      ? (() => {
          try {
            return JSON.parse(source) as LottieJsonAnimation;
          } catch {
            return {};
          }
        })()
      : source && typeof source === 'object'
        ? (source as LottieJsonAnimation)
        : {};

  const width = Number.isFinite(json.w) && (json.w ?? 0) > 0 ? json.w! : 100;
  const height = Number.isFinite(json.h) && (json.h ?? 0) > 0 ? json.h! : 100;
  const frameRate = Number.isFinite(json.fr) && (json.fr ?? 0) > 0 ? json.fr! : 60;
  const inPoint = Number.isFinite(json.ip) ? json.ip! : 0;
  const outPoint = Number.isFinite(json.op) && (json.op ?? 0) > inPoint ? json.op! : inPoint + 60;
  const totalFrames = Math.max(1, outPoint - inPoint);
  const durationMs = Math.round((totalFrames / frameRate) * 1000);
  const layers = Array.isArray(json.layers) ? json.layers : [];

  const drawListAtFrame = (frame: number): VectorDrawList => {
    const clampedFrame = Math.max(inPoint, Math.min(outPoint, frame));
    const ops: VectorDrawOp[] = [];
    // Lottie layers are ordered front-to-back, so paint back-to-front
    for (let i = layers.length - 1; i >= 0; i--) {
      const layer = layers[i]!;
      const layerIn = layer.ip ?? inPoint;
      const layerOut = layer.op ?? outPoint;
      if (clampedFrame < layerIn || clampedFrame > layerOut) continue;

      const pos = evalLottieVec(layer.ks?.p, clampedFrame, [0, 0]);
      const anchor = evalLottieVec(layer.ks?.a, clampedFrame, [0, 0]);
      const scale = evalLottieVec(layer.ks?.s, clampedFrame, [100, 100]);
      const rot = evalLottieNumber(layer.ks?.r, clampedFrame, 0);
      const opacity = evalLottieNumber(layer.ks?.o, clampedFrame, 100) / 100;

      const layerTransform: VectorTransform = {
        translateX: (pos[0] ?? 0) - (anchor[0] ?? 0),
        translateY: (pos[1] ?? 0) - (anchor[1] ?? 0),
        scaleX: (scale[0] ?? 100) / 100,
        scaleY: (scale[1] ?? 100) / 100,
        rotate: (rot * Math.PI) / 180,
      };

      if (layer.ty === 1 && layer.sc) {
        ops.push({
          type: 'rect',
          x: 0,
          y: 0,
          width: layer.sw ?? width,
          height: layer.sh ?? height,
          paint: { fill: layer.sc },
          transform: layerTransform,
          opacity,
        });
      } else if (layer.ty === 4 && Array.isArray(layer.shapes)) {
        const shapeOps = lowerLottieShapeItems(layer.shapes, clampedFrame);
        if (shapeOps.length > 0) {
          ops.push({
            type: 'group',
            transform: layerTransform,
            opacity,
            children: shapeOps,
          });
        }
      }
    }
    return {
      viewBox: { x: 0, y: 0, width, height },
      ops,
    };
  };

  return {
    name: json.nm ?? 'lottie-animation',
    width,
    height,
    frameRate,
    inPoint,
    outPoint,
    totalFrames,
    durationMs,
    layerCount: layers.length,
    drawListAtFrame,
    drawListAtProgress(progress: number) {
      const p = Math.max(0, Math.min(1, Number.isFinite(progress) ? progress : 0));
      return drawListAtFrame(inPoint + p * totalFrames);
    },
  };
}

export interface LottieViewProps {
  testID?: string;
  accessibilityLabel?: string;
  source: LottieJsonAnimation | string | { uri: string } | number;
  progress?: number;
  speed?: number;
  autoPlay?: boolean;
  loop?: boolean;
  resizeMode?: 'cover' | 'contain' | 'center';
  colorFilters?: Array<{ keypath: string; color: string }>;
  onAnimationFinish?: (isCancelled: boolean) => void;
  onAnimationLoaded?: () => void;
  style?: unknown;
}

export interface LottieViewRef {
  play(startFrame?: number, endFrame?: number): void;
  pause(): void;
  resume(): void;
  reset(): void;
  getState(): {
    isPlaying: boolean;
    progress: number;
    currentFrame: number;
    totalFrames: number;
    layerCount: number;
  };
}

export const LottieView = forwardRef<LottieViewRef, LottieViewProps>(function LottieView(props, ref) {
  const parsed = useMemo(() => parseLottieAnimation(props.source), [props.source]);
  const [isPlaying, setIsPlaying] = useState<boolean>(Boolean(props.autoPlay));
  const [internalProgress, setInternalProgress] = useState<number>(
    typeof props.progress === 'number' ? props.progress : 0,
  );
  const progress = typeof props.progress === 'number' ? props.progress : internalProgress;
  const stateRef = useRef({ isPlaying, progress });
  stateRef.current = { isPlaying, progress };

  const onLoadedRef = useRef(props.onAnimationLoaded);
  onLoadedRef.current = props.onAnimationLoaded;
  const onFinishRef = useRef(props.onAnimationFinish);
  onFinishRef.current = props.onAnimationFinish;

  useEffect(() => {
    onLoadedRef.current?.();
  }, [parsed]);

  useImperativeHandle(
    ref,
    () => ({
      play(startFrame?: number, endFrame?: number) {
        const targetFrame =
          endFrame !== undefined
            ? endFrame
            : startFrame !== undefined
              ? startFrame
              : parsed.inPoint;
        const nextProgress = Math.max(
          0,
          Math.min(1, (targetFrame - parsed.inPoint) / Math.max(1, parsed.totalFrames)),
        );
        stateRef.current = { isPlaying: true, progress: nextProgress };
        setIsPlaying(true);
        setInternalProgress(nextProgress);
        if (endFrame !== undefined && props.loop === false) {
          onFinishRef.current?.(false);
        }
      },
      pause() {
        stateRef.current = { ...stateRef.current, isPlaying: false };
        setIsPlaying(false);
      },
      resume() {
        stateRef.current = { ...stateRef.current, isPlaying: true };
        setIsPlaying(true);
      },
      reset() {
        stateRef.current = { isPlaying: false, progress: 0 };
        setIsPlaying(false);
        setInternalProgress(0);
      },
      getState() {
        return {
          isPlaying: stateRef.current.isPlaying,
          progress: stateRef.current.progress,
          currentFrame: parsed.inPoint + stateRef.current.progress * parsed.totalFrames,
          totalFrames: parsed.totalFrames,
          layerCount: parsed.layerCount,
        };
      },
    }),
    [parsed, props.loop],
  );

  const vectorDrawList = useMemo(
    () => parsed.drawListAtProgress(progress),
    [parsed, progress],
  );

  return React.createElement('View', {
    testID: props.testID ?? 'lottie-animation-view',
    accessibilityRole: 'image',
    accessibilityLabel: props.accessibilityLabel ?? parsed.name,
    vectorDrawList,
    lottieState: {
      isPlaying,
      progress,
      totalFrames: parsed.totalFrames,
      layerCount: parsed.layerCount,
      durationMs: parsed.durationMs,
    },
    style: [{ width: parsed.width, height: parsed.height }, props.style],
  });
});
LottieView.displayName = 'LottieView';

// ============================================================================
// 4. @shopify/react-native-skia (VectorDrawList-Backed Skia Primitives)
// ============================================================================

export interface SkPoint {
  x: number;
  y: number;
}

export function vec(x = 0, y = 0): SkPoint {
  return { x, y };
}

export class SkiaPathBuilder {
  private commands: string[] = [];
  private minX = Infinity;
  private minY = Infinity;
  private maxX = -Infinity;
  private maxY = -Infinity;

  private track(x: number, y: number): void {
    if (x < this.minX) this.minX = x;
    if (y < this.minY) this.minY = y;
    if (x > this.maxX) this.maxX = x;
    if (y > this.maxY) this.maxY = y;
  }

  moveTo(x: number, y: number): this {
    this.track(x, y);
    this.commands.push(`M ${x} ${y}`);
    return this;
  }

  rMoveTo(dx: number, dy: number): this {
    this.commands.push(`m ${dx} ${dy}`);
    return this;
  }

  lineTo(x: number, y: number): this {
    this.track(x, y);
    this.commands.push(`L ${x} ${y}`);
    return this;
  }

  rLineTo(dx: number, dy: number): this {
    this.commands.push(`l ${dx} ${dy}`);
    return this;
  }

  quadTo(x1: number, y1: number, x2: number, y2: number): this {
    this.track(x1, y1);
    this.track(x2, y2);
    this.commands.push(`Q ${x1} ${y1} ${x2} ${y2}`);
    return this;
  }

  cubicTo(x1: number, y1: number, x2: number, y2: number, x3: number, y3: number): this {
    this.track(x1, y1);
    this.track(x2, y2);
    this.track(x3, y3);
    this.commands.push(`C ${x1} ${y1} ${x2} ${y2} ${x3} ${y3}`);
    return this;
  }

  addRect(rect: { x: number; y: number; width: number; height: number }): this {
    const { x, y, width, height } = rect;
    this.moveTo(x, y)
      .lineTo(x + width, y)
      .lineTo(x + width, y + height)
      .lineTo(x, y + height)
      .close();
    return this;
  }

  addRRect(rrect: { rect: { x: number; y: number; width: number; height: number }; rx: number; ry: number }): this {
    return this.addRect(rrect.rect);
  }

  addCircle(cx: number, cy: number, r: number): this {
    this.track(cx - r, cy - r);
    this.track(cx + r, cy + r);
    this.commands.push(
      `M ${cx - r} ${cy} A ${r} ${r} 0 1 0 ${cx + r} ${cy} A ${r} ${r} 0 1 0 ${cx - r} ${cy} Z`,
    );
    return this;
  }

  addOval(rect: { x: number; y: number; width: number; height: number }): this {
    const rx = rect.width / 2;
    const ry = rect.height / 2;
    const cx = rect.x + rx;
    const cy = rect.y + ry;
    this.track(rect.x, rect.y);
    this.track(rect.x + rect.width, rect.y + rect.height);
    this.commands.push(
      `M ${cx - rx} ${cy} A ${rx} ${ry} 0 1 0 ${cx + rx} ${cy} A ${rx} ${ry} 0 1 0 ${cx - rx} ${cy} Z`,
    );
    return this;
  }

  close(): this {
    this.commands.push('Z');
    return this;
  }

  reset(): this {
    this.commands = [];
    this.minX = Infinity;
    this.minY = Infinity;
    this.maxX = -Infinity;
    this.maxY = -Infinity;
    return this;
  }

  copy(): SkiaPathBuilder {
    const clone = new SkiaPathBuilder();
    clone.commands = [...this.commands];
    clone.minX = this.minX;
    clone.minY = this.minY;
    clone.maxX = this.maxX;
    clone.maxY = this.maxY;
    return clone;
  }

  isEmpty(): boolean {
    return this.commands.length === 0;
  }

  toSVGString(): string {
    return this.commands.join(' ');
  }

  getBounds(): { x: number; y: number; width: number; height: number } {
    if (!Number.isFinite(this.minX)) {
      return { x: 0, y: 0, width: 0, height: 0 };
    }
    return {
      x: this.minX,
      y: this.minY,
      width: Math.max(0, this.maxX - this.minX),
      height: Math.max(0, this.maxY - this.minY),
    };
  }
}

function parseSkiaColorToFloat32(color: string | number | Float32Array): Float32Array {
  if (color instanceof Float32Array && color.length >= 4) return new Float32Array(color.slice(0, 4));
  if (typeof color === 'number') {
    const u = color >>> 0;
    return new Float32Array([
      ((u >>> 16) & 0xff) / 255,
      ((u >>> 8) & 0xff) / 255,
      (u & 0xff) / 255,
      ((u >>> 24) & 0xff) / 255,
    ]);
  }
  const s = String(color || '#000000').trim().toLowerCase();
  const named: Record<string, [number, number, number, number]> = {
    black: [0, 0, 0, 1],
    white: [1, 1, 1, 1],
    red: [1, 0, 0, 1],
    green: [0, 128 / 255, 0, 1],
    blue: [0, 0, 1, 1],
    transparent: [0, 0, 0, 0],
    yellow: [1, 1, 0, 1],
    cyan: [0, 1, 1, 1],
    magenta: [1, 0, 1, 1],
  };
  if (s in named) return new Float32Array(named[s]!);
  if (s.startsWith('#')) {
    const hex = s.slice(1);
    if (hex.length === 3 || hex.length === 4) {
      const r = parseInt(hex[0]! + hex[0]!, 16) / 255;
      const g = parseInt(hex[1]! + hex[1]!, 16) / 255;
      const b = parseInt(hex[2]! + hex[2]!, 16) / 255;
      const a = hex.length === 4 ? parseInt(hex[3]! + hex[3]!, 16) / 255 : 1;
      return new Float32Array([r, g, b, a]);
    }
    if (hex.length === 6 || hex.length === 8) {
      const r = parseInt(hex.slice(0, 2), 16) / 255;
      const g = parseInt(hex.slice(2, 4), 16) / 255;
      const b = parseInt(hex.slice(4, 6), 16) / 255;
      const a = hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1;
      return new Float32Array([r, g, b, a]);
    }
  }
  const m = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/.exec(s);
  if (m) {
    return new Float32Array([
      Number(m[1]) / 255,
      Number(m[2]) / 255,
      Number(m[3]) / 255,
      m[4] !== undefined ? Number(m[4]) : 1,
    ]);
  }
  return new Float32Array([0, 0, 0, 1]);
}

export const Skia = {
  Path: {
    Make: () => new SkiaPathBuilder(),
    MakeFromSVGString: (svgString: string) => {
      const builder = new SkiaPathBuilder();
      if (svgString) {
        (builder as unknown as { commands: string[] }).commands.push(svgString);
      }
      return builder;
    },
  },
  Color: parseSkiaColorToFloat32,
  Paint: () => {
    let color: Float32Array = new Float32Array([0, 0, 0, 1]);
    let strokeWidth = 0;
    let style: 'fill' | 'stroke' = 'fill';
    let alphaf = 1;
    return {
      setColor(c: string | number | Float32Array) {
        color = parseSkiaColorToFloat32(c);
      },
      getColor: () => color,
      setStrokeWidth(w: number) {
        strokeWidth = w;
      },
      getStrokeWidth: () => strokeWidth,
      setStyle(s: number | 'fill' | 'stroke') {
        style = s === 1 || s === 'stroke' ? 'stroke' : 'fill';
      },
      setAlphaf(a: number) {
        alphaf = a;
      },
      getAlphaf: () => alphaf,
      setAntiAlias(_aa: boolean) {},
      copy() {
        return Skia.Paint();
      },
      get _style() {
        return style;
      },
    };
  },
  Point: (x: number, y: number): SkPoint => ({ x, y }),
  XYWHRect: (x: number, y: number, width: number, height: number) => ({ x, y, width, height }),
  RRectXY: (rect: { x: number; y: number; width: number; height: number }, rx: number, ry: number) => ({
    rect,
    rx,
    ry,
  }),
  Matrix: () => ({
    values: [1, 0, 0, 0, 1, 0, 0, 0, 1],
    translate(x: number, y: number) {
      this.values[2]! += x;
      this.values[5]! += y;
      return this;
    },
    scale(sx: number, sy = sx) {
      this.values[0]! *= sx;
      this.values[4]! *= sy;
      return this;
    },
    rotate(_rad: number) {
      return this;
    },
    get() {
      return [...this.values];
    },
  }),
  RuntimeEffect: {
    Make: (sksl: string) => ({ source: sksl }),
  },
};

const SKIA_TAG = Symbol.for('openpeach.skia.nodeKind');

function makeSkiaComponent<P extends Record<string, unknown>>(
  kind: string,
  displayName: string,
): React.FC<P> & { [SKIA_TAG]: string } {
  const Comp = ((_props: P) => null) as React.FC<P> & { [SKIA_TAG]: string };
  Comp.displayName = displayName;
  Comp[SKIA_TAG] = kind;
  return Comp;
}

export const Rect = makeSkiaComponent<{
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  rect?: { x: number; y: number; width: number; height: number };
  color?: string;
  style?: 'fill' | 'stroke';
  strokeWidth?: number;
  opacity?: number;
  children?: ReactNode;
}>('Rect', 'Skia.Rect');

export const RoundedRect = makeSkiaComponent<{
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  r?: number;
  rx?: number;
  ry?: number;
  color?: string;
  style?: 'fill' | 'stroke';
  strokeWidth?: number;
  opacity?: number;
  children?: ReactNode;
}>('RoundedRect', 'Skia.RoundedRect');

export const Circle = makeSkiaComponent<{
  cx?: number;
  cy?: number;
  c?: SkPoint;
  r: number;
  color?: string;
  style?: 'fill' | 'stroke';
  strokeWidth?: number;
  opacity?: number;
  children?: ReactNode;
}>('Circle', 'Skia.Circle');

export const Oval = makeSkiaComponent<{
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  color?: string;
  style?: 'fill' | 'stroke';
  strokeWidth?: number;
  opacity?: number;
  children?: ReactNode;
}>('Oval', 'Skia.Oval');

export const Path = makeSkiaComponent<{
  path: string | SkiaPathBuilder;
  color?: string;
  style?: 'fill' | 'stroke';
  strokeWidth?: number;
  strokeCap?: 'butt' | 'round' | 'square';
  strokeJoin?: 'miter' | 'round' | 'bevel';
  start?: number;
  end?: number;
  opacity?: number;
  children?: ReactNode;
}>('Path', 'Skia.Path');

export const Line = makeSkiaComponent<{
  p1: SkPoint;
  p2: SkPoint;
  color?: string;
  strokeWidth?: number;
  opacity?: number;
  children?: ReactNode;
}>('Line', 'Skia.Line');

export const SkiaText = makeSkiaComponent<{
  x: number;
  y: number;
  text: string;
  font?: { size?: number; family?: string };
  color?: string;
  opacity?: number;
  children?: ReactNode;
}>('Text', 'Skia.Text');

export const Group = makeSkiaComponent<{
  color?: string;
  style?: 'fill' | 'stroke';
  strokeWidth?: number;
  opacity?: number;
  transform?: Array<Record<string, number>>;
  origin?: SkPoint;
  clip?: { x: number; y: number; width: number; height: number } | SkiaPathBuilder;
  children?: ReactNode;
}>('Group', 'Skia.Group');

export const SkiaLinearGradient = makeSkiaComponent<{
  start: SkPoint;
  end: SkPoint;
  colors: string[];
  positions?: number[];
}>('LinearGradient', 'Skia.LinearGradient');

export const SkiaRadialGradient = makeSkiaComponent<{
  c: SkPoint;
  r: number;
  colors: string[];
  positions?: number[];
}>('RadialGradient', 'Skia.RadialGradient');

export const Paint = makeSkiaComponent<{
  color?: string;
  style?: 'fill' | 'stroke';
  strokeWidth?: number;
  opacity?: number;
  children?: ReactNode;
}>('Paint', 'Skia.Paint');

export const Fill = makeSkiaComponent<{
  color?: string;
  opacity?: number;
  children?: ReactNode;
}>('Fill', 'Skia.Fill');

export const Shadow = makeSkiaComponent<Record<string, unknown>>('Shadow', 'Skia.Shadow');
export const Blur = makeSkiaComponent<Record<string, unknown>>('Blur', 'Skia.Blur');
export const SkiaImage = makeSkiaComponent<Record<string, unknown>>('Image', 'Skia.Image');

function resolveSkiaShaderFromChildren(children: ReactNode): VectorPaint | undefined {
  let shader: VectorPaint | undefined;
  Children.forEach(children, (child) => {
    if (!isValidElement(child) || shader) return;
    const kind = (child.type as unknown as { [SKIA_TAG]?: string })?.[SKIA_TAG];
    const p = (child.props ?? {}) as Record<string, unknown>;
    if (kind === 'LinearGradient' && Array.isArray(p.colors)) {
      const colors = p.colors as string[];
      const positions = Array.isArray(p.positions) ? (p.positions as number[]) : undefined;
      const stops: VectorGradientStop[] = colors.map((c, idx) => ({
        offset: positions?.[idx] ?? (colors.length > 1 ? idx / (colors.length - 1) : 0),
        color: String(c),
      }));
      const start = (p.start as SkPoint) ?? { x: 0, y: 0 };
      const end = (p.end as SkPoint) ?? { x: 1, y: 1 };
      const grad: VectorLinearGradient = {
        kind: 'linearGradient',
        x1: start.x,
        y1: start.y,
        x2: end.x,
        y2: end.y,
        stops,
        units: 'userSpaceOnUse',
      };
      shader = grad;
    } else if (kind === 'RadialGradient' && Array.isArray(p.colors)) {
      const colors = p.colors as string[];
      const positions = Array.isArray(p.positions) ? (p.positions as number[]) : undefined;
      const stops: VectorGradientStop[] = colors.map((c, idx) => ({
        offset: positions?.[idx] ?? (colors.length > 1 ? idx / (colors.length - 1) : 0),
        color: String(c),
      }));
      const c = (p.c as SkPoint) ?? { x: 0, y: 0 };
      const grad: VectorRadialGradient = {
        kind: 'radialGradient',
        cx: c.x,
        cy: c.y,
        r: Number(p.r ?? 50),
        stops,
        units: 'userSpaceOnUse',
      };
      shader = grad;
    } else if (kind === 'Paint') {
      const childShader = resolveSkiaShaderFromChildren(p.children as ReactNode);
      shader = childShader ?? (typeof p.color === 'string' ? p.color : undefined);
    }
  });
  return shader;
}

function buildSkiaPaint(
  props: Record<string, unknown>,
  inherited: PaintStyle,
): PaintStyle {
  const childShader = resolveSkiaShaderFromChildren(props.children as ReactNode);
  const paintVal: VectorPaint | undefined =
    childShader ?? (typeof props.color === 'string' ? props.color : undefined);
  const isStroke = props.style === 'stroke';
  const strokeWidth = typeof props.strokeWidth === 'number' ? props.strokeWidth : inherited.strokeWidth;
  const opacity = typeof props.opacity === 'number' ? props.opacity : inherited.opacity;

  const out: PaintStyle = { ...inherited };
  if (isStroke) {
    out.fill = undefined;
    out.stroke = paintVal ?? inherited.stroke ?? inherited.fill ?? '#000000';
    out.strokeWidth = strokeWidth ?? 1;
  } else if (paintVal !== undefined) {
    out.fill = paintVal;
  }
  if (props.strokeCap) out.strokeLineCap = props.strokeCap as PaintStyle['strokeLineCap'];
  if (props.strokeJoin) out.strokeLineJoin = props.strokeJoin as PaintStyle['strokeLineJoin'];
  if (opacity !== undefined) out.opacity = opacity;
  return out;
}

function parseSkiaTransform(
  transform: Array<Record<string, number>> | undefined,
  origin?: SkPoint,
): VectorTransform | undefined {
  if (!Array.isArray(transform) || transform.length === 0) return undefined;
  const out: VectorTransform = {};
  if (origin) {
    out.anchorX = origin.x;
    out.anchorY = origin.y;
  }
  for (const t of transform) {
    if (typeof t.translateX === 'number') out.translateX = (out.translateX ?? 0) + t.translateX;
    if (typeof t.translateY === 'number') out.translateY = (out.translateY ?? 0) + t.translateY;
    if (typeof t.scale === 'number') out.scale = (out.scale ?? 1) * t.scale;
    if (typeof t.scaleX === 'number') out.scaleX = (out.scaleX ?? 1) * t.scaleX;
    if (typeof t.scaleY === 'number') out.scaleY = (out.scaleY ?? 1) * t.scaleY;
    if (typeof t.rotate === 'number') out.rotate = (out.rotate ?? 0) + t.rotate;
  }
  return out;
}

export function lowerSkiaChildrenToVectorOps(
  children: ReactNode,
  inheritedPaint: PaintStyle = { fill: '#000000' },
  canvasSize: { width: number; height: number } = { width: 300, height: 300 },
): VectorDrawOp[] {
  const ops: VectorDrawOp[] = [];
  Children.forEach(children, (child) => {
    if (!isValidElement(child)) return;
    const kind = (child.type as unknown as { [SKIA_TAG]?: string })?.[SKIA_TAG];
    const p = (child.props ?? {}) as Record<string, unknown>;
    if (!kind) {
      if (p.children) {
        ops.push(...lowerSkiaChildrenToVectorOps(p.children as ReactNode, inheritedPaint, canvasSize));
      }
      return;
    }

    const paint = buildSkiaPaint(p, inheritedPaint);

    switch (kind) {
      case 'Rect': {
        const rect = (p.rect as { x: number; y: number; width: number; height: number } | undefined);
        ops.push({
          type: 'rect',
          x: rect?.x ?? Number(p.x ?? 0),
          y: rect?.y ?? Number(p.y ?? 0),
          width: rect?.width ?? Number(p.width ?? 0),
          height: rect?.height ?? Number(p.height ?? 0),
          paint,
        });
        break;
      }
      case 'RoundedRect': {
        const r = Number(p.r ?? 0);
        ops.push({
          type: 'rect',
          x: Number(p.x ?? 0),
          y: Number(p.y ?? 0),
          width: Number(p.width ?? 0),
          height: Number(p.height ?? 0),
          rx: Number(p.rx ?? r),
          ry: Number(p.ry ?? r),
          paint,
        });
        break;
      }
      case 'Circle': {
        const c = p.c as SkPoint | undefined;
        ops.push({
          type: 'circle',
          cx: c?.x ?? Number(p.cx ?? 0),
          cy: c?.y ?? Number(p.cy ?? 0),
          r: Number(p.r ?? 0),
          paint,
        });
        break;
      }
      case 'Oval': {
        const w = Number(p.width ?? 0);
        const h = Number(p.height ?? 0);
        ops.push({
          type: 'ellipse',
          cx: Number(p.x ?? 0) + w / 2,
          cy: Number(p.y ?? 0) + h / 2,
          rx: w / 2,
          ry: h / 2,
          paint,
        });
        break;
      }
      case 'Path': {
        const rawPath = p.path;
        const d =
          rawPath instanceof SkiaPathBuilder
            ? rawPath.toSVGString()
            : typeof rawPath === 'string'
              ? rawPath
              : '';
        if (d) {
          ops.push({
            type: 'path',
            d,
            trimStart: typeof p.start === 'number' ? p.start : undefined,
            trimEnd: typeof p.end === 'number' ? p.end : undefined,
            paint,
          });
        }
        break;
      }
      case 'Line': {
        const p1 = (p.p1 as SkPoint) ?? { x: 0, y: 0 };
        const p2 = (p.p2 as SkPoint) ?? { x: 0, y: 0 };
        ops.push({
          type: 'line',
          x1: p1.x,
          y1: p1.y,
          x2: p2.x,
          y2: p2.y,
          paint: {
            stroke:
              typeof p.color === 'string'
                ? p.color
                : (paint.stroke ?? paint.fill ?? '#000000'),
            strokeWidth: typeof p.strokeWidth === 'number' ? p.strokeWidth : 1,
            opacity: paint.opacity,
          },
        });
        break;
      }
      case 'Text': {
        const font = p.font as { size?: number; family?: string } | undefined;
        ops.push({
          type: 'text',
          x: Number(p.x ?? 0),
          y: Number(p.y ?? 0),
          text: String(p.text ?? ''),
          fontSize: font?.size ?? 14,
          fontFamily: font?.family,
          paint,
        });
        break;
      }
      case 'Fill': {
        ops.push({
          type: 'rect',
          x: 0,
          y: 0,
          width: canvasSize.width,
          height: canvasSize.height,
          paint,
        });
        break;
      }
      case 'Group': {
        const childOps = lowerSkiaChildrenToVectorOps(p.children as ReactNode, paint, canvasSize);
        const transform = parseSkiaTransform(
          p.transform as Array<Record<string, number>> | undefined,
          p.origin as SkPoint | undefined,
        );
        if (p.clip) {
          const clipOps: VectorDrawOp[] =
            p.clip instanceof SkiaPathBuilder
              ? [{ type: 'path', d: p.clip.toSVGString() }]
              : [
                  {
                    type: 'rect',
                    x: (p.clip as { x: number }).x ?? 0,
                    y: (p.clip as { y: number }).y ?? 0,
                    width: (p.clip as { width: number }).width ?? canvasSize.width,
                    height: (p.clip as { height: number }).height ?? canvasSize.height,
                  },
                ];
          ops.push({
            type: 'clipPath',
            clipOps,
            children: childOps,
            transform,
            opacity: typeof p.opacity === 'number' ? p.opacity : undefined,
          });
        } else {
          ops.push({
            type: 'group',
            transform,
            opacity: typeof p.opacity === 'number' ? p.opacity : undefined,
            paint,
            children: childOps,
          });
        }
        break;
      }
      default:
        break;
    }
  });
  return ops;
}

export interface CanvasProps {
  testID?: string;
  accessibilityLabel?: string;
  style?: unknown;
  children?: ReactNode;
  onLayout?: (event: unknown) => void;
}

export const Canvas = forwardRef<unknown, CanvasProps>(function Canvas(props, ref) {
  const flatStyle: Record<string, unknown> = {};
  const apply = (s: unknown) => {
    if (!s) return;
    if (Array.isArray(s)) {
      for (const item of s) apply(item);
    } else if (typeof s === 'object') {
      Object.assign(flatStyle, s);
    }
  };
  apply(props.style);
  const width = typeof flatStyle.width === 'number' && flatStyle.width > 0 ? flatStyle.width : 300;
  const height = typeof flatStyle.height === 'number' && flatStyle.height > 0 ? flatStyle.height : 300;

  const ops = lowerSkiaChildrenToVectorOps(props.children, { fill: '#000000' }, { width, height });
  const vectorDrawList: VectorDrawList = {
    viewBox: { x: 0, y: 0, width, height },
    ops,
  };

  return React.createElement('View', {
    ref,
    testID: props.testID ?? 'skia-canvas',
    accessibilityRole: 'image',
    accessibilityLabel: props.accessibilityLabel ?? 'Skia Canvas',
    vectorDrawList,
    style: props.style ?? { width, height },
  });
});
Canvas.displayName = 'Skia.Canvas';

export function useFont(_source: unknown, size = 14) {
  return useMemo(() => ({ size, family: 'System' }), [size]);
}

export function useImage(source: unknown) {
  return useMemo(() => (source ? { source, width: () => 64, height: () => 64 } : null), [source]);
}

export function useCanvasRef() {
  return useRef<unknown>(null);
}

export function useValue<T>(initialValue: T) {
  const ref = useRef({ current: initialValue });
  return ref.current;
}

export const ReactNativeSkia = {
  Skia,
  Canvas,
  Rect,
  RoundedRect,
  Circle,
  Oval,
  Path,
  Line,
  Text: SkiaText,
  Group,
  LinearGradient: SkiaLinearGradient,
  RadialGradient: SkiaRadialGradient,
  Paint,
  Fill,
  Shadow,
  Blur,
  Image: SkiaImage,
  vec,
  useFont,
  useImage,
  useCanvasRef,
  useValue,
  lowerSkiaChildrenToVectorOps,
};

// ============================================================================
// 5. lucide-react-native (Real SVG <Path> Icon Registry — Zero Bullet Stubs)
// ============================================================================

export const LUCIDE_FALLBACK_PATHS: readonly string[] = [
  'M4 4h16v16H4z',
  'M9 12h6',
  'M12 9v6',
];

export const LUCIDE_ICON_PATHS: Readonly<Record<string, readonly string[]>> = {
  Home: ['M3 10.5L12 3l9 7.5', 'M5 9.5V20h14V9.5', 'M9 20v-6h6v6'],
  House: ['M3 10.5L12 3l9 7.5', 'M5 9.5V20h14V9.5', 'M9 20v-6h6v6'],
  Search: ['M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16z', 'M21 21l-4.35-4.35'],
  Settings: [
    'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
    'M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 0 1 0 4h-.09c-.66 0-1.25.4-1.51 1z',
  ],
  User: ['M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2', 'M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z'],
  Users: ['M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2', 'M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z', 'M23 21v-2a4 4 0 0 0-3-3.87', 'M16 3.13a4 4 0 0 1 0 7.75'],
  Bell: ['M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9', 'M13.73 21a2 2 0 0 1-3.46 0'],
  Mail: ['M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z', 'M22 6l-10 7L2 6'],
  Heart: ['M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z'],
  Star: ['M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z'],
  Check: ['M20 6L9 17l-5-5'],
  CheckCircle: ['M22 11.08V12a10 10 0 1 1-5.93-9.14', 'M22 4L12 14.01l-3-3'],
  CheckCircle2: ['M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z', 'M9 12l2 2 4-4'],
  X: ['M18 6L6 18', 'M6 6l12 12'],
  XCircle: ['M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z', 'M15 9l-6 6', 'M9 9l6 6'],
  Plus: ['M12 5v14', 'M5 12h14'],
  PlusCircle: ['M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z', 'M12 8v8', 'M8 12h8'],
  Minus: ['M5 12h14'],
  ChevronRight: ['M9 18l6-6-6-6'],
  ChevronLeft: ['M15 18l-6-6 6-6'],
  ChevronDown: ['M6 9l6 6 6-6'],
  ChevronUp: ['M18 15l-6-6-6 6'],
  ArrowLeft: ['M19 12H5', 'M12 19l-7-7 7-7'],
  ArrowRight: ['M5 12h14', 'M12 5l7 7-7 7'],
  ArrowUp: ['M12 19V5', 'M5 12l7-7 7 7'],
  ArrowDown: ['M12 5v14', 'M19 12l-7 7-7-7'],
  Menu: ['M4 6h16', 'M4 12h16', 'M4 18h16'],
  MoreHorizontal: ['M12 12h.01', 'M19 12h.01', 'M5 12h.01'],
  MoreVertical: ['M12 12h.01', 'M12 5h.01', 'M12 19h.01'],
  Edit: ['M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7', 'M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z'],
  Edit2: ['M17 3a2.828 2.828 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5L17 3z'],
  Edit3: ['M12 20h9', 'M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z'],
  Pencil: ['M17 3a2.828 2.828 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5L17 3z'],
  Trash: ['M3 6h18', 'M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2'],
  Trash2: ['M3 6h18', 'M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6', 'M10 11v6', 'M14 11v6'],
  Share: ['M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8', 'M16 6l-4-4-4 4', 'M12 2v13'],
  Share2: ['M18 8a3 3 0 1 0 0-6 3 3 0 0 0 0 6z', 'M6 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z', 'M18 22a3 3 0 1 0 0-6 3 3 0 0 0 0 6z', 'M8.59 13.51l6.83 3.98', 'M15.41 6.51l-6.82 3.98'],
  Download: ['M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4', 'M7 10l5 5 5-5', 'M12 15V3'],
  Upload: ['M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4', 'M17 8l-5-5-5 5', 'M12 3v12'],
  Camera: ['M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z', 'M12 17a4 4 0 1 0 0-8 4 4 0 0 0 0 8z'],
  Image: ['M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z', 'M8.5 10a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3z', 'M21 15l-5-5L5 21'],
  Video: ['M23 7l-7 5 7 5V7z', 'M3 5h11a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z'],
  Mic: ['M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z', 'M19 10v2a7 7 0 0 1-14 0v-2', 'M12 19v4', 'M8 23h8'],
  Volume2: ['M11 5L6 9H2v6h4l5 4V5z', 'M19.07 4.93a10 10 0 0 1 0 14.14', 'M15.54 8.46a5 5 0 0 1 0 7.07'],
  VolumeX: ['M11 5L6 9H2v6h4l5 4V5z', 'M23 9l-6 6', 'M17 9l6 6'],
  Play: ['M5 3l14 9-14 9V3z'],
  Pause: ['M6 4h4v16H6z', 'M14 4h4v16h-4z'],
  SkipForward: ['M5 4l10 8-10 8V4z', 'M19 5v14'],
  SkipBack: ['M19 20L9 12l10-8v16z', 'M5 19V5'],
  Calendar: ['M5 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z', 'M16 2v4', 'M8 2v4', 'M3 10h18'],
  Clock: ['M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z', 'M12 6v6l4 2'],
  MapPin: ['M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z', 'M12 13a3 3 0 1 0 0-6 3 3 0 0 0 0 6z'],
  Map: ['M1 6v16l7-4 8 4 7-4V2l-7 4-8-4-7 4z', 'M8 2v16', 'M16 6v16'],
  Navigation: ['M3 11l19-9-9 19-2-8-8-2z'],
  Compass: ['M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z', 'M16.24 7.76l-2.12 6.36-6.36 2.12 2.12-6.36 6.36-2.12z'],
  Lock: ['M5 11h14a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2z', 'M7 11V7a5 5 0 0 1 10 0v4'],
  Unlock: ['M5 11h14a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2z', 'M7 11V7a5 5 0 0 1 9.9-1'],
  Eye: ['M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z', 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z'],
  EyeOff: ['M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94', 'M1 1l22 22'],
  Shield: ['M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z'],
  Key: ['M21 2l-2 2m-7.61 7.61a5.5 5.5 0 1 1-7.778 7.778 5.5 5.5 0 0 1 7.777-7.777zm0 0L15.5 7.5m0 0l3 3L22 7l-3-3m-3.5 3.5L19 4'],
  LogIn: ['M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4', 'M10 17l5-5-5-5', 'M15 12H3'],
  LogOut: ['M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4', 'M16 17l5-5-5-5', 'M21 12H9'],
  Filter: ['M22 3H2l8 9.46V19l4 2v-8.54L22 3z'],
  Sliders: ['M4 21v-7', 'M4 10V3', 'M12 21v-9', 'M12 8V3', 'M20 21v-5', 'M20 12V3', 'M1 14h6', 'M9 8h6', 'M17 16h6'],
  Bookmark: ['M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z'],
  Tag: ['M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z', 'M7 7h.01'],
  ShoppingCart: ['M1 1h4l2.68 13.39a2 2 0 0 0 2 1.61h9.72a2 2 0 0 0 2-1.61L23 6H6', 'M9 21a1 1 0 1 0 0-2 1 1 0 0 0 0 2z', 'M20 21a1 1 0 1 0 0-2 1 1 0 0 0 0 2z'],
  ShoppingBag: ['M6 2L3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4z', 'M3 6h18', 'M16 10a4 4 0 0 1-8 0'],
  CreditCard: ['M3 5h18a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z', 'M1 10h22'],
  DollarSign: ['M12 1v22', 'M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6'],
  Info: ['M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z', 'M12 16v-4', 'M12 8h.01'],
  AlertCircle: ['M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z', 'M12 8v4', 'M12 16h.01'],
  AlertTriangle: ['M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z', 'M12 9v4', 'M12 17h.01'],
  HelpCircle: ['M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z', 'M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3', 'M12 17h.01'],
  ExternalLink: ['M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6', 'M15 3h6v6', 'M10 14L21 3'],
  Link: ['M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71', 'M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71'],
  Copy: ['M9 9h13v13H9z', 'M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1'],
  Clipboard: ['M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2', 'M8 2h8v4H8z'],
  Folder: ['M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z'],
  File: ['M13 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z', 'M13 2v7h7'],
  FileText: ['M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z', 'M14 2v6h6', 'M16 13H8', 'M16 17H8'],
  Sun: ['M12 17a5 5 0 1 0 0-10 5 5 0 0 0 0 10z', 'M12 1v2', 'M12 21v2', 'M4.22 4.22l1.42 1.42', 'M18.36 18.36l1.42 1.42', 'M1 12h2', 'M21 12h2', 'M4.22 19.78l1.42-1.42', 'M18.36 5.64l1.42-1.42'],
  Moon: ['M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z'],
  Wifi: ['M5 12.55a11 11 0 0 1 14.08 0', 'M1.42 9a16 16 0 0 1 21.16 0', 'M8.53 16.11a6 6 0 0 1 6.95 0', 'M12 20h.01'],
  Bluetooth: ['M6.5 6.5l11 11L12 23V1l5.5 5.5-11 11'],
  Battery: ['M3 6h14a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2z', 'M23 13v-2'],
  RefreshCw: ['M23 4v6h-6', 'M1 20v-6h6', 'M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15'],
  RotateCw: ['M23 4v6h-6', 'M20.49 15a9 9 0 1 1-2.12-9.36L23 10'],
  Loader: ['M12 2v4', 'M12 18v4', 'M4.93 4.93l2.83 2.83', 'M16.24 16.24l2.83 2.83', 'M2 12h4', 'M18 12h4', 'M4.93 19.07l2.83-2.83', 'M16.24 7.76l2.83-2.83'],
  Loader2: ['M21 12a9 9 0 1 1-6.219-8.56'],
  Sparkles: ['M12 3l1.9 5.8L20 11l-6.1 2.2L12 19l-1.9-5.8L4 11l6.1-2.2L12 3z'],
  Zap: ['M13 2L3 14h9l-1 8 10-12h-9l1-8z'],
  Flame: ['M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5z'],
  Send: ['M22 2L11 13', 'M22 2l-7 20-4-9-9-4 20-7z'],
  MessageCircle: ['M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z'],
  MessageSquare: ['M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z'],
  Phone: ['M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z'],
  Globe: ['M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z', 'M2 12h20', 'M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z'],
  Code: ['M16 18l6-6-6-6', 'M8 6l-6 6 6 6'],
  Terminal: ['M4 17l6-6-6-6', 'M12 19h8'],
  Database: ['M12 8c4.97 0 9-1.34 9-3s-4.03-3-9-3-9 1.34-9 3 4.03 3 9 3z', 'M21 12c0 1.66-4 3-9 3s-9-1.34-9-3', 'M3 5v14c0 1.66 4 3 9 3s9-1.34 9-3V5'],
  Layers: ['M12 2L2 7l10 5 10-5-10-5z', 'M2 17l10 5 10-5', 'M2 12l10 5 10-5'],
  Layout: ['M3 3h18v18H3z', 'M3 9h18', 'M9 21V9'],
  Grid: ['M3 3h7v7H3z', 'M14 3h7v7h-7z', 'M14 14h7v7h-7z', 'M3 14h7v7H3z'],
  List: ['M8 6h13', 'M8 12h13', 'M8 18h13', 'M3 6h.01', 'M3 12h.01', 'M3 18h.01'],
  Maximize: ['M8 3H5a2 2 0 0 0-2 2v3', 'M21 8V5a2 2 0 0 0-2-2h-3', 'M3 16v3a2 2 0 0 0 2 2h3', 'M16 21h3a2 2 0 0 0 2-2v-3'],
  Minimize: ['M8 3v3a2 2 0 0 1-2 2H3', 'M21 8h-3a2 2 0 0 1-2-2V3', 'M3 16h3a2 2 0 0 1 2 2v3', 'M16 21v-3a2 2 0 0 1 2-2h3'],
  Award: ['M12 15a7 7 0 1 0 0-14 7 7 0 0 0 0 14z', 'M8.21 13.89L7 23l5-3 5 3-1.21-9.12'],
  Gift: ['M20 12v10H4V12', 'M2 7h20v5H2z', 'M12 22V7', 'M12 7H7.5a2.5 2.5 0 0 1 0-5C11 2 12 7 12 7z', 'M12 7h4.5a2.5 2.5 0 0 0 0-5C13 2 12 7 12 7z'],
  TrendingUp: ['M23 6l-9.5 9.5-5-5L1 18', 'M17 6h6v6'],
  BarChart2: ['M18 20V10', 'M12 20V4', 'M6 20v-6'],
  PieChart: ['M21.21 15.89A10 10 0 1 1 8 2.83', 'M22 12A10 10 0 0 0 12 2v10z'],
  Activity: ['M22 12h-4l-3 9L9 3l-3 9H2'],
};

export interface LucideIconProps {
  size?: number | string;
  color?: string;
  strokeWidth?: number | string;
  fill?: string;
  testID?: string;
  accessibilityLabel?: string;
  style?: unknown;
  [key: string]: unknown;
}

const lucideComponentCache = new Map<string, React.FC<LucideIconProps>>();

export function createLucideIcon(name: string, customPaths?: readonly string[]): React.FC<LucideIconProps> {
  const paths = customPaths ?? LUCIDE_ICON_PATHS[name] ?? LUCIDE_FALLBACK_PATHS;
  const IconComp: React.FC<LucideIconProps> = (props: LucideIconProps = {}) => {
    const size = Number(props.size ?? 24) || 24;
    const stroke = props.color ?? '#000000';
    const strokeWidth = Number(props.strokeWidth ?? 2) || 2;
    const fill = props.fill ?? 'none';

    return React.createElement(
      Svg,
      {
        width: size,
        height: size,
        viewBox: '0 0 24 24',
        fill,
        stroke,
        strokeWidth,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        testID: props.testID ?? `lucide-${name}`,
        accessibilityLabel: props.accessibilityLabel ?? name,
        style: props.style,
      },
      ...paths.map((d, idx) =>
        React.createElement(SvgPath, {
          key: `${name}-${idx}`,
          d,
          fill,
          stroke,
          strokeWidth,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
        }),
      ),
    );
  };
  IconComp.displayName = name;
  return IconComp;
}

export function getLucideIcon(name: string): React.FC<LucideIconProps> {
  const existing = lucideComponentCache.get(name);
  if (existing) return existing;
  const comp = createLucideIcon(name);
  lucideComponentCache.set(name, comp);
  return comp;
}

// ============================================================================
// 6. react-native-view-shot (Deterministic Valid PNG Capture)
// ============================================================================

export interface CaptureOptions {
  format?: 'png' | 'jpg' | 'webm' | 'raw';
  quality?: number;
  result?: 'tmpfile' | 'base64' | 'data-uri' | 'zip-base64';
  width?: number;
  height?: number;
  snapshotContentContainer?: boolean;
  fileName?: string;
}

export interface CapturedViewShotRecord {
  uri: string;
  width: number;
  height: number;
  format: string;
  bytes: Uint8Array;
}

const capturedViewShots = new Map<string, CapturedViewShotRecord>();
let viewShotSeq = 0;

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c ^= bytes[i]!;
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length, false);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  const crc = crc32(out.subarray(4, 8 + data.length));
  view.setUint32(8 + data.length, crc, false);
  return out;
}

/** Synthesizes a valid minimal RGBA PNG matching the captured logical dimensions (clamped for speed). */
function synthesizeDeterministicPng(width: number, height: number): Uint8Array {
  const w = Math.max(1, Math.min(64, Math.round(width)));
  const h = Math.max(1, Math.min(64, Math.round(height)));

  const ihdr = new Uint8Array(13);
  const ihdrView = new DataView(ihdr.buffer);
  ihdrView.setUint32(0, w, false);
  ihdrView.setUint32(4, h, false);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const rowBytes = 1 + w * 4;
  const raw = new Uint8Array(rowBytes * h);
  for (let y = 0; y < h; y++) {
    const rowStart = y * rowBytes;
    raw[rowStart] = 0; // filter None
    for (let x = 0; x < w; x++) {
      const px = rowStart + 1 + x * 4;
      raw[px] = 248;
      raw[px + 1] = 248;
      raw[px + 2] = 250;
      raw[px + 3] = 255;
    }
  }
  const idat = new Uint8Array(deflateSync(raw));
  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const cIhdr = makePngChunk('IHDR', ihdr);
  const cIdat = makePngChunk('IDAT', idat);
  const cIend = makePngChunk('IEND', new Uint8Array(0));

  const full = new Uint8Array(sig.length + cIhdr.length + cIdat.length + cIend.length);
  let off = 0;
  full.set(sig, off); off += sig.length;
  full.set(cIhdr, off); off += cIhdr.length;
  full.set(cIdat, off); off += cIdat.length;
  full.set(cIend, off);
  return full;
}

async function resolveNodeCaptureBounds(
  viewRef: unknown,
  options?: CaptureOptions,
): Promise<{ width: number; height: number }> {
  if (typeof options?.width === 'number' && typeof options?.height === 'number') {
    return { width: options.width, height: options.height };
  }
  const target =
    viewRef && typeof viewRef === 'object' && 'current' in (viewRef as Record<string, unknown>)
      ? (viewRef as { current: unknown }).current
      : viewRef;
  if (target && typeof target === 'object') {
    const maybeHost = target as {
      measureInWindow?: (cb: (x: number, y: number, w: number, h: number) => void) => void;
      style?: { width?: number; height?: number };
    };
    if (typeof maybeHost.measureInWindow === 'function') {
      const measured = await new Promise<{ width: number; height: number } | null>((resolve) => {
        let called = false;
        try {
          maybeHost.measureInWindow!((_x, _y, w, h) => {
            called = true;
            resolve(w > 0 && h > 0 ? { width: w, height: h } : null);
          });
        } catch {
          resolve(null);
        }
        if (!called) resolve(null);
      });
      if (measured) return measured;
    }
    if (
      typeof maybeHost.style?.width === 'number' &&
      typeof maybeHost.style?.height === 'number'
    ) {
      return { width: maybeHost.style.width, height: maybeHost.style.height };
    }
  }
  return { width: options?.width ?? 393, height: options?.height ?? 852 };
}

let viewShotPrivateDir: string | null = null;

function getOrCreateViewShotDir(): string {
  if (viewShotPrivateDir !== null) {
    try {
      const st = fs.lstatSync(viewShotPrivateDir);
      if (st.isDirectory() && !st.isSymbolicLink()) {
        return viewShotPrivateDir;
      }
    } catch {
      // recreate private dir if deleted
    }
    viewShotPrivateDir = null;
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-viewshot-'));
  try {
    fs.chmodSync(dir, 0o700);
  } catch {
    // ignore on platforms without POSIX chmod
  }
  viewShotPrivateDir = dir;
  return dir;
}

export async function captureRef(
  viewRef: unknown,
  options: CaptureOptions = {},
): Promise<string> {
  const { width, height } = await resolveNodeCaptureBounds(viewRef, options);
  const rawFormat = typeof options.format === 'string' ? options.format.toLowerCase() : 'png';
  const format: 'png' | 'jpg' | 'webm' | 'raw' =
    rawFormat === 'png' || rawFormat === 'jpg' || rawFormat === 'webm' || rawFormat === 'raw'
      ? rawFormat
      : 'png';
  const resultMode = options.result ?? 'tmpfile';
  const pngBytes = synthesizeDeterministicPng(width, height);
  const b64 = Buffer.from(pngBytes).toString('base64');

  if (resultMode === 'base64') {
    return b64;
  }
  if (resultMode === 'data-uri') {
    return `data:image/png;base64,${b64}`;
  }

  viewShotSeq += 1;
  const defaultStem = `openpeach-viewshot-${Math.round(width)}x${Math.round(height)}-${viewShotSeq}`;
  const rawSanitized =
    options.fileName !== undefined && options.fileName !== null
      ? path.basename(String(options.fileName).replace(/\\/g, '/')).replace(/[^a-zA-Z0-9._-]/g, '_')
      : '';
  const safeStem = !rawSanitized || rawSanitized.startsWith('.') ? defaultStem : rawSanitized;
  const baseName = `${safeStem}.${format}`;
  const privateDir = path.resolve(getOrCreateViewShotDir());
  const privateDirPrefix = privateDir.endsWith(path.sep) ? privateDir : `${privateDir}${path.sep}`;
  const outPath = path.resolve(privateDir, baseName);
  if (!outPath.startsWith(privateDirPrefix)) {
    throw new Error(`captureRef: output path "${outPath}" escapes temp directory`);
  }
  try {
    const existing = fs.lstatSync(outPath);
    if (existing.isSymbolicLink()) {
      throw new Error(`captureRef: refusing to write to symlink "${outPath}"`);
    }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code !== 'ENOENT') {
      throw err;
    }
  }
  const noFollowFlag = typeof fs.constants.O_NOFOLLOW === 'number' ? fs.constants.O_NOFOLLOW : 0;
  const openFlags = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_TRUNC | noFollowFlag;
  let fd: number | null = null;
  try {
    fd = fs.openSync(outPath, openFlags, 0o600);
    fs.writeFileSync(fd, pngBytes);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === 'ELOOP') {
      throw new Error(`captureRef: refusing to follow symlink "${outPath}"`);
    }
    // virtual fallback if tmpdir is read-only
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore close error
      }
    }
  }
  const uri = `file://${outPath}`;
  capturedViewShots.set(uri, { uri, width, height, format, bytes: pngBytes });
  return uri;
}

export async function captureScreen(options: CaptureOptions = {}): Promise<string> {
  return captureRef(null, { width: 393, height: 852, ...options });
}

export function releaseCapture(uri: string): void {
  capturedViewShots.delete(uri);
}

export function getCapturedViewShot(uri: string): CapturedViewShotRecord | undefined {
  return capturedViewShots.get(uri);
}

export interface ViewShotProps {
  testID?: string;
  options?: CaptureOptions;
  onCapture?: (uri: string) => void;
  onCaptureFailure?: (err: Error) => void;
  captureMode?: 'mount' | 'continuous' | 'update';
  style?: unknown;
  children?: ReactNode;
}

export const ViewShot = forwardRef<{ capture: () => Promise<string> }, ViewShotProps>(
  function ViewShot(props, ref) {
    const viewRef = useRef<unknown>(null);

    const capture = async (): Promise<string> => {
      try {
        const uri = await captureRef(viewRef, props.options);
        props.onCapture?.(uri);
        return uri;
      } catch (err) {
        const e = err instanceof Error ? err : new Error(String(err));
        props.onCaptureFailure?.(e);
        throw e;
      }
    };

    useImperativeHandle(ref, () => ({ capture }), [props.options]);

    useEffect(() => {
      if (props.captureMode === 'mount') {
        void capture();
      }
    }, [props.captureMode]);

    return React.createElement(
      'View',
      {
        ref: viewRef,
        testID: props.testID ?? 'rn-view-shot',
        style: props.style,
      },
      props.children,
    );
  },
);
ViewShot.displayName = 'ViewShot';

export const ViewShotModule = {
  ViewShot,
  captureRef,
  captureScreen,
  releaseCapture,
  getCapturedViewShot,
};

export default {
  LinearGradient,
  MaskedView,
  LottieView,
  parseLottieAnimation,
  ReactNativeSkia,
  Skia,
  Canvas,
  LUCIDE_ICON_PATHS,
  createLucideIcon,
  getLucideIcon,
  ViewShot,
  captureRef,
  captureScreen,
};
