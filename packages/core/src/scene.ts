/**
 * OpenPeach Core — Clean-room Scene Graph, Flexbox Layout Engine,
 * Liquid Glass Descriptors, Damage Rect Tracking, Model/Presentation Layer Separation,
 * Spring Physics & Presentation-Layer Hit Testing.
 */

import { DEFAULT_SPRING, nativeStepSpring, type SpringConfig, type SpringState } from './ffi.ts';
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
  opacity: number;
}

export interface LinearGradientStyle {
  colors: string[];
  stops?: number[];
  start?: [number, number];
  end?: [number, number];
}

export interface NodeStyle {
  position?: 'relative' | 'absolute';
  top?: number;
  left?: number;
  right?: number;
  bottom?: number;
  flex?: number;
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
  margin?: number;
  marginVertical?: number;
  marginHorizontal?: number;
  marginTop?: number;
  marginBottom?: number;
  marginLeft?: number;
  marginRight?: number;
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
  cornerCurve?: 'continuous' | 'circular';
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
  letterSpacing?: number;
  lineHeight?: number;
  textAlign?: 'left' | 'center' | 'right' | 'justify' | 'start' | 'end';
  maxLines?: number;
  ellipsis?: string;
  svgPath?: string;
  contentMode?: 'cover' | 'contain' | 'fill';
  overflow?: 'visible' | 'hidden' | 'scroll';
  zIndex?: number;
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
  virtualization?: VirtualizationMetadata;
  trapsHitTest?: boolean;
  overlayRole?: 'backdrop' | 'modal' | 'sheet' | 'alert';
  style?: NodeStyle;
  spring?: boolean | Partial<SpringConfig>;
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
  theme?: Partial<ThemeEnvironment>;
  children?: SceneNodeInput[];
  [key: string]: unknown;
}

export interface ComputeLayoutOptions {
  stretchCrossAxis?: boolean;
  theme?: Partial<ThemeEnvironment>;
}

export interface LayoutNode extends Omit<SceneNodeInput, 'children' | 'theme'> {
  modelRect: Rect;
  presentationRect: Rect;
  presentationTransform: PresentationTransform;
  scrollMetrics?: ScrollMetrics;
  theme?: ThemeEnvironment;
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

  if (activeTextMeasurer) {
    const measured = activeTextMeasurer(text, effectiveStyle, maxWidth);
    if (measured) {
      return measured;
    }
  }

  const fontSize = effectiveStyle.fontSize ?? 16;
  const lineHeight = effectiveStyle.lineHeight ?? Math.round(fontSize * 1.35);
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

function shiftLayoutSubtree(node: LayoutNode, dx: number, dy: number): void {
  if (Math.abs(dx) < 1e-6 && Math.abs(dy) < 1e-6) return;
  node.modelRect = {
    ...node.modelRect,
    x: Math.round((node.modelRect.x + dx) * 100) / 100,
    y: Math.round((node.modelRect.y + dy) * 100) / 100,
  };
  node.presentationRect = {
    ...node.presentationRect,
    x: Math.round((node.presentationRect.x + dx) * 100) / 100,
    y: Math.round((node.presentationRect.y + dy) * 100) / 100,
  };
  for (const child of node.children) {
    shiftLayoutSubtree(child, dx, dy);
  }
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

export function computeLayout(
  node: SceneNodeInput,
  available: Rect = { x: 0, y: 0, width: 393, height: 852 },
  options: ComputeLayoutOptions = {}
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
  const padTop = style.paddingTop ?? style.paddingVertical ?? style.padding ?? 0;
  const padBottom = style.paddingBottom ?? style.paddingVertical ?? style.padding ?? 0;
  const padLeft = style.paddingLeft ?? style.paddingHorizontal ?? style.padding ?? 0;
  const padRight = style.paddingRight ?? style.paddingHorizontal ?? style.padding ?? 0;

  const resolvedW = resolveDimension(style.width, available.width);
  const resolvedH = resolveDimension(style.height, available.height);
  let width = resolvedW ?? available.width;
  let height: number | null = resolvedH ?? null;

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
  const allChildren = node.children ?? [];
  const flowChildren = allChildren.filter((c) => c.style?.position !== 'absolute');
  const absChildren = allChildren.filter((c) => c.style?.position === 'absolute');

  const innerX = available.x + padLeft;
  const innerY = available.y + padTop;
  let innerWidth = Math.max(0, width - padLeft - padRight);
  const innerHeight =
    height != null
      ? Math.max(0, height - padTop - padBottom)
      : Math.max(0, available.height - padTop - padBottom);

  const laidOutFlow: LayoutNode[] = [];

  if (direction === 'row') {
    const isHugWidth = style.width == null && (style.flex ?? 0) === 0 && !stretchCrossAxis;
    const totalGap = gap * Math.max(0, flowChildren.length - 1);
    const flexChildren = flowChildren.filter((c) => (c.style?.flex ?? 0) > 0);
    const totalFlex = flexChildren.reduce((sum, c) => sum + (c.style?.flex ?? 0), 0);

    let fixedWidth = 0;
    const preMeasured = flowChildren.map((child) => {
      if ((child.style?.flex ?? 0) > 0) return null;
      if (isHugWidth && child.type === 'Text' && child.style?.width == null) {
        const fontSize = child.style?.fontSize ?? 16;
        const textStyle: NodeStyle = {
          ...child.style,
          letterSpacing: child.style?.letterSpacing ?? (fontSize === 16 ? -0.31 : undefined),
          maxLines: child.style?.maxLines ?? 1,
        };
        const measured = computeLayout(
          { ...child, style: textStyle },
          { x: 0, y: 0, width: 1000, height: 1000 },
          { stretchCrossAxis: false, theme: activeTheme }
        );
        const exactW = Math.ceil(measured.modelRect.width);
        const exactH = Math.ceil(measured.modelRect.height);
        measured.modelRect.width = exactW;
        measured.modelRect.height = exactH;
        measured.presentationRect = { ...measured.modelRect, width: exactW + 6 };
        fixedWidth += exactW;
        return measured;
      }
      const measured = computeLayout(
        child,
        {
          x: 0,
          y: 0,
          width: innerWidth,
          height: innerHeight,
        },
        { stretchCrossAxis: false, theme: activeTheme }
      );
      fixedWidth += measured.modelRect.width;
      return measured;
    });

    if (isHugWidth && totalFlex === 0) {
      innerWidth = fixedWidth + totalGap;
      width = innerWidth + padLeft + padRight;
    }

    const remainingWidth = Math.max(0, innerWidth - fixedWidth - totalGap);
    const contentW =
      (totalFlex > 0 ? innerWidth - totalGap : fixedWidth) + totalGap;
    const freeW = Math.max(0, innerWidth - contentW);
    const justify = style.justifyContent ?? 'flex-start';

    let cursorX = innerX;
    let extraGap = 0;
    if (justify === 'center') cursorX = innerX + freeW / 2;
    else if (justify === 'flex-end') cursorX = innerX + freeW;
    else if (justify === 'space-between' && flowChildren.length > 1) {
      extraGap = freeW / (flowChildren.length - 1);
    } else if (justify === 'space-around' && flowChildren.length > 0) {
      extraGap = freeW / flowChildren.length;
      cursorX = innerX + extraGap / 2;
    } else if (justify === 'space-evenly' && flowChildren.length > 0) {
      extraGap = freeW / (flowChildren.length + 1);
      cursorX = innerX + extraGap;
    }

    let maxChildHeight = 0;

    flowChildren.forEach((child, idx) => {
      const flex = child.style?.flex ?? 0;
      let laid: LayoutNode;
      if (flex > 0) {
        const childW = (remainingWidth * flex) / totalFlex;
        laid = computeLayout(
          child,
          {
            x: cursorX,
            y: innerY,
            width: childW,
            height: child.style?.height ?? innerHeight,
          },
          { stretchCrossAxis: (style.alignItems ?? 'stretch') === 'stretch', theme: activeTheme }
        );
      } else if (isHugWidth && child.type === 'Text' && child.style?.width == null) {
        laid = preMeasured[idx]!;
        shiftLayoutSubtree(laid, cursorX - laid.modelRect.x, innerY - laid.modelRect.y);
      } else {
        const isPctW = typeof child.style?.width === 'string' && child.style.width.trim().endsWith('%');
        const childW = isPctW ? innerWidth : preMeasured[idx]!.modelRect.width;
        laid = computeLayout(
          child,
          {
            x: cursorX,
            y: innerY,
            width: childW,
            height: innerHeight,
          },
          { stretchCrossAxis: false, theme: activeTheme }
        );
      }
      laidOutFlow.push(laid);
      cursorX += laid.modelRect.width + gap + extraGap;
      maxChildHeight = Math.max(maxChildHeight, laid.modelRect.height);
    });

    if (height == null) {
      height = maxChildHeight + padTop + padBottom;
    }
    const finalInnerH = Math.max(0, height - padTop - padBottom);
    const align = style.alignItems ?? 'stretch';
    if (align === 'center' || align === 'flex-end') {
      for (const laid of laidOutFlow) {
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
        shiftLayoutSubtree(laid, 0, targetY - laid.modelRect.y);
      }
    }
  } else {
    const align = style.alignItems ?? 'stretch';
    const childStretch = stretchCrossAxis && align === 'stretch';
    const totalGap = gap * Math.max(0, flowChildren.length - 1);
    const flexChildren = flowChildren.filter((c) => (c.style?.flex ?? 0) > 0);
    const totalFlex = flexChildren.reduce((sum, c) => sum + (c.style?.flex ?? 0), 0);

    let fixedHeight = 0;
    const preMeasured = flowChildren.map((child) => {
      if ((child.style?.flex ?? 0) > 0) return null;
      const measured = computeLayout(
        child,
        {
          x: innerX,
          y: 0,
          width: innerWidth,
          height: innerHeight,
        },
        { stretchCrossAxis: childStretch, theme: activeTheme }
      );
      fixedHeight += measured.modelRect.height;
      return measured;
    });

    const remainingHeight = Math.max(0, innerHeight - fixedHeight - totalGap);
    let cursorY = innerY - (node.scrollOffset ?? 0);

    flowChildren.forEach((child, idx) => {
      const flex = child.style?.flex ?? 0;
      const childH =
        flex > 0
          ? (remainingHeight * flex) / totalFlex
          : preMeasured[idx]!.modelRect.height;
      const measuredW = flex > 0 ? (child.style?.width ?? innerWidth) : preMeasured[idx]!.modelRect.width;
      const childW =
        child.style?.width ??
        (flex > 0 && childStretch ? innerWidth : childStretch ? innerWidth : measuredW);

      let laid: LayoutNode;
      if (flex > 0) {
        laid = computeLayout(
          child,
          {
            x: innerX,
            y: cursorY,
            width: childW,
            height: childH,
          },
          { stretchCrossAxis: childStretch, theme: activeTheme }
        );
        // Ensure proportional flex height is honored when child has no explicit height
        if (child.style?.height == null && Math.abs(laid.modelRect.height - childH) > 0.5) {
          laid.modelRect.height = Math.round(childH * 100) / 100;
          laid.presentationRect = { ...laid.modelRect };
        }
      } else {
        laid = preMeasured[idx]!;
        shiftLayoutSubtree(laid, innerX - laid.modelRect.x, cursorY - laid.modelRect.y);
      }

      laidOutFlow.push(laid);
      cursorY += laid.modelRect.height + gap;
    });

    // Shrink-to-fit width for non-stretched column containers without explicit width
    if (!stretchCrossAxis && style.width == null && laidOutFlow.length > 0) {
      const maxChildW = laidOutFlow.reduce((m, c) => Math.max(m, c.modelRect.width), 0);
      if (maxChildW > 0) {
        innerWidth = maxChildW;
        width = maxChildW + padLeft + padRight;
      }
    }

    const contentH =
      laidOutFlow.reduce((s, c) => s + c.modelRect.height, 0) + totalGap;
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

    laidOutFlow.forEach((laid, idx) => {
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
      shiftLayoutSubtree(laid, targetX - laid.modelRect.x, dy);
    });
  }

  const finalH = height ?? 0;

  // Layout position: 'absolute' children relative to this container's border box
  const laidOutAbs: LayoutNode[] = absChildren.map((child) => {
    const cs = child.style ?? {};
    const absW = cs.width ?? (cs.left != null && cs.right != null ? Math.max(0, width - cs.left - cs.right) : width);
    const absH = cs.height ?? (cs.top != null && cs.bottom != null ? Math.max(0, finalH - cs.top - cs.bottom) : finalH);
    const rightAnchoredHug = cs.left == null && cs.right != null && cs.width == null;
    const bottomAnchoredHug = cs.top == null && cs.bottom != null && cs.height == null;
    const absX =
      available.x +
      (cs.left != null ? cs.left : cs.right != null && !rightAnchoredHug ? width - absW - cs.right : 0);
    const absY =
      available.y +
      (cs.top != null ? cs.top : cs.bottom != null && !bottomAnchoredHug ? finalH - absH - cs.bottom : 0);
    const laid = computeLayout(
      child,
      { x: absX, y: absY, width: absW, height: absH },
      { stretchCrossAxis: false, theme: activeTheme }
    );
    const shiftX = rightAnchoredHug
      ? available.x + width - laid.modelRect.width - cs.right! - laid.modelRect.x
      : 0;
    const shiftY = bottomAnchoredHug
      ? available.y + finalH - laid.modelRect.height - cs.bottom! - laid.modelRect.y
      : 0;
    if (shiftX !== 0 || shiftY !== 0) {
      shiftLayoutSubtree(laid, shiftX, shiftY);
    }
    return laid;
  });

  // Preserve original child z-order
  let flowIdx = 0;
  let absIdx = 0;
  const laidOutChildren: LayoutNode[] = allChildren.map((c) =>
    c.style?.position === 'absolute' ? laidOutAbs[absIdx++]! : laidOutFlow[flowIdx++]!
  );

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

  return {
    ...node,
    style,
    ...(activeTheme ? { theme: activeTheme } : {}),
    glassEffect: node.glassEffect ? { ...node.glassEffect } : undefined,
    modelRect,
    presentationRect: { ...modelRect },
    presentationTransform: {
      translateX: style.translateX ?? 0,
      translateY: style.translateY ?? 0,
      scale: style.scale ?? 1,
      opacity: style.opacity ?? 1,
    },
    ...(scrollMetrics ? { scrollMetrics } : {}),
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

    if (
      Boolean(prevNode.focused) !== Boolean(nextNode.focused) ||
      (prevNode.selectionStart ?? null) !== (nextNode.selectionStart ?? null) ||
      (prevNode.selectionEnd ?? null) !== (nextNode.selectionEnd ?? null) ||
      Boolean(prevNode.caretVisible) !== Boolean(nextNode.caretVisible) ||
      (prevNode.composingText ?? '') !== (nextNode.composingText ?? '')
    ) {
      damage.push({ ...nextVis, nodeKey: key, reason: 'focus' });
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
    const hit = hitTest(child, x, y, interactiveOnly);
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
      const cVis = getVisualRect(child);
      const insideTrap =
        x >= cVis.x &&
        x <= cVis.x + cVis.width &&
        y >= cVis.y &&
        y <= cVis.y + cVis.height;
      if (insideTrap) {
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
    ...(node.focused ? { focused: true } : {}),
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
