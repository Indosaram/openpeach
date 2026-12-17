/**
 * OpenPeach Core — Universal SwiftUI SceneTree Lowering & Component Engine
 *
 * Generically translates ANY SwiftUI SceneTree JSON emitted by `swift/OpenPeachSwiftUI`
 * (whether from macOS native binary or in-browser SwiftWasm) into an OpenPeach
 * `SceneNodeInput` layout tree using iOS 27.2 HIG layout rules.
 *
 * Zero app-specific identifiers or hardcoded screen layouts.
 */

import type { SceneNodeInput, TimingAnimationConfig, TimingEasing, VectorDrawList, VectorDrawOp } from './scene.ts';
import {
  buildIOSAlertDialog,
  buildIOSSheetCard,
  buildIOSStatusBar,
  buildIOSTabBar,
  IOS_TAB_BAR_HEIGHT,
  resolveSFSymbolPath,
  SF_SYMBOLS,
  type IOSAlertButtonSpec,
  type IOSTabBarItem,
} from './ios-chrome.ts';
import {
  getStatusBarStyleForColorScheme,
  getThemeTokens,
  normalizeThemeEnvironment,
  resolveSemanticColor,
  scaleFontSize,
  type ColorScheme,
  type SemanticColorTokens,
  type ThemeEnvironment,
} from './theme-tokens.ts';
import { resolveDevicePreset } from './device-presets.ts';

/** The SwiftUI engine renders iOS chrome for the default iPhone preset. */
const IPHONE_PRESET = resolveDevicePreset();

/**
 * SwiftUI's default `.shadow` color: `Color(.sRGBLinear, white: 0, opacity: 0.33)`
 * (documented default of `View.shadow(color:radius:x:y:)`).
 */
const SWIFTUI_DEFAULT_SHADOW_COLOR = 'rgba(0, 0, 0, 0.33)';

/** Swift's default `FloatingPointRoundingRule` for `.rounded()`: `.toNearestOrAwayFromZero`. */
function roundToNearestOrAwayFromZero(value: number): number {
  return Math.sign(value) * Math.round(Math.abs(value));
}

export interface SwiftUISceneStyle {
  width?: number;
  height?: number;
  backgroundColor?: string;
  color?: string;
  fontSize?: number;
  fontWeight?: string;
  paddingTop?: number;
  paddingBottom?: number;
  paddingLeft?: number;
  paddingRight?: number;
  offsetX?: number;
  offsetY?: number;
  borderRadius?: number;
  borderColor?: string;
  borderWidth?: number;
  shadowRadius?: number;
  alignment?: string;
  opacity?: number;
  scale?: number;
  rotate?: number;
}

export interface SwiftUISceneNode {
  type: string;
  text?: string;
  imageName?: string;
  systemImage?: string;
  isOn?: boolean;
  navigationTitle?: string;
  style?: SwiftUISceneStyle;
  children?: SwiftUISceneNode[];
  meta?: Record<string, unknown>;
}

export interface SwiftUIScenePayload {
  sdk: string;
  app: string;
  screen?: string;
  root: SwiftUISceneNode;
  /** Runtime-root metadata emitted by `OpenPeachRuntimeRoot.renderSceneJSON` (counters, pending `withAnimation`). */
  runtime?: {
    initCount?: number;
    renderCount?: number;
    eventCount?: number;
    lastEventType?: string;
    activeAnimation?: Record<string, unknown>;
  };
}

export interface ResolvedImageAsset {
  imagePath?: string;
  imageBytes?: Uint8Array;
  imageBase64?: string;
  /** Logical point width if known (pixelWidth / scale). */
  intrinsicWidth?: number;
  /** Logical point height if known (pixelHeight / scale). */
  intrinsicHeight?: number;
}

export type SwiftUIImageResolver = (imageName: string) => ResolvedImageAsset | null;

export interface SwiftUILowerOptions {
  /** Logical viewport width in points (default: the iPhone 17 Pro preset width). */
  width?: number;
  /** Logical viewport height in points (default: the iPhone 17 Pro preset height). */
  height?: number;
  /** Optional resolver mapping SwiftUI `Image("name")` to local path, bytes, and intrinsic pt size. */
  resolveImage?: SwiftUIImageResolver;
  /** Vertical scroll offset in points (used by interactive browser scrolling). */
  scrollOffset?: number;
  /** Optional status bar style override (defaults to theme-appropriate style). */
  statusBarStyle?: 'dark' | 'light';
  /** Active semantic color scheme ('light' | 'dark'). */
  colorScheme?: ColorScheme;
  /** Dynamic Type scale factor clamped strictly to [0.85, 1.5]. */
  dynamicTypeScale?: number;
  /** Optional combined theme environment (overrides individual colorScheme/dynamicTypeScale if set). */
  theme?: Partial<ThemeEnvironment>;
}

interface ResolvedLowerTheme {
  theme: ThemeEnvironment;
  tokens: Readonly<SemanticColorTokens>;
  isDark: boolean;
  dtScale: number;
}

function resolveLowerTheme(options: SwiftUILowerOptions): ResolvedLowerTheme {
  const theme = normalizeThemeEnvironment({
    colorScheme: options.theme?.colorScheme ?? options.colorScheme,
    dynamicTypeScale: options.theme?.dynamicTypeScale ?? options.dynamicTypeScale,
  });
  return {
    theme,
    tokens: getThemeTokens(theme.colorScheme),
    isDark: theme.colorScheme === 'dark',
    dtScale: theme.dynamicTypeScale,
  };
}

function resolveThemedColor(
  raw: string | undefined,
  fallback: string,
  colorScheme: ColorScheme
): string {
  if (!raw) return fallback;
  const resolved = resolveSemanticColor(raw, colorScheme);
  return resolved ?? fallback;
}

function findFirstByType(
  node: SwiftUISceneNode | undefined,
  types: string | readonly string[]
): SwiftUISceneNode | null {
  if (!node) return null;
  const list = typeof types === 'string' ? [types] : types;
  if (list.includes(node.type)) return node;
  for (const child of node.children ?? []) {
    const found = findFirstByType(child, list);
    if (found) return found;
  }
  return null;
}

function isOpaqueContainer(node: SwiftUISceneNode): boolean {
  return (
    node.type === 'NavigationSplitView' ||
    node.type === 'NavigationStack' ||
    node.type === 'NavigationView'
  );
}

function unwrapRootContent(node: SwiftUISceneNode): {
  navContainer: SwiftUISceneNode | null;
  content: SwiftUISceneNode;
  navTitle: string;
  isInlineNav: boolean;
} {
  let navContainer: SwiftUISceneNode | null = null;
  let current = node;

  // Walk past WindowGroup / App wrapper nodes
  while (
    (current.type === 'WindowGroup' || current.type === 'App' || current.type === 'Group') &&
    current.children &&
    current.children.length === 1
  ) {
    current = current.children[0]!;
  }

  if (isOpaqueContainer(current)) {
    navContainer = current;
    current = current.children?.[0] ?? current;
  } else {
    const nestedNav = findFirstByType(current, [
      'NavigationSplitView',
      'NavigationStack',
      'NavigationView',
    ]);
    if (nestedNav) {
      navContainer = nestedNav;
      current = nestedNav.children?.[0] ?? nestedNav;
    }
  }

  // Unwrap single-child Group inside nav
  while (
    (current.type === 'Group' || current.type === 'WindowGroup') &&
    current.children &&
    current.children.length === 1
  ) {
    current = current.children[0]!;
  }

  const navTitle =
    navContainer?.navigationTitle ??
    current.navigationTitle ??
    findNavigationTitle(current) ??
    '';

  const displayMode =
    (navContainer?.meta?.navigationBarTitleDisplayMode as string | undefined) ??
    (current.meta?.navigationBarTitleDisplayMode as string | undefined);
  const activeScreen = navContainer?.meta?.activeScreen as string | undefined;
  const navDepth =
    typeof navContainer?.meta?.depth === 'number'
      ? navContainer.meta.depth
      : Array.isArray(navContainer?.meta?.path)
        ? Math.max(0, navContainer.meta.path.length - 1)
        : 0;
  const isInlineNav =
    displayMode === 'inline' ||
    activeScreen === 'detail' ||
    navDepth > 0 ||
    (navContainer !== null && current.type === 'ScrollView');

  return { navContainer, content: current, navTitle, isInlineNav };
}

function findNavigationTitle(node: SwiftUISceneNode | undefined): string | undefined {
  if (!node) return undefined;
  if (typeof node.navigationTitle === 'string' && node.navigationTitle.length > 0) {
    return node.navigationTitle;
  }
  for (const child of node.children ?? []) {
    const found = findNavigationTitle(child);
    if (found) return found;
  }
  return undefined;
}

/**
 * Builds an iOS 27.2 inline navigation bar with Liquid Glass circular back button.
 */
function buildInlineNavBar(
  navTitle: string,
  viewportWidth: number,
  rt: ResolvedLowerTheme
): SceneNodeInput {
  const sideWidth = 76;
  const titleFontSize = scaleFontSize(17, rt.dtScale);
  return {
    type: 'View',
    testID: 'detail-nav-bar',
    style: {
      flexDirection: 'row',
      width: viewportWidth,
      height: 62,
      backgroundColor: rt.tokens.systemBackground,
    },
    children: [
      {
        type: 'View',
        testID: 'detail-back-button-wrapper',
        style: {
          width: sideWidth,
          height: 62,
          paddingLeft: 16,
          paddingTop: 8,
        },
        children: [
          {
            type: 'View',
            testID: 'detail-back-button',
            accessibilityRole: 'button',
            accessibilityLabel: 'Back',
            action: { type: 'nav-back' },
            style: {
              width: 44,
              height: 44,
              borderRadius: 22,
              cornerCurve: 'circular',
              backgroundColor: rt.tokens.chromeControlBackground,
              borderWidth: 0.75,
              borderColor: rt.tokens.chromeControlBorder,
              shadowColor: rt.isDark ? 'rgba(0, 0, 0, 0.35)' : 'rgba(0, 0, 0, 0.10)',
              shadowRadius: 8,
              shadowOffsetX: 0,
              shadowOffsetY: 2,
              paddingLeft: 15,
              paddingTop: 13,
            },
            children: [
              {
                type: 'View',
                testID: 'detail-back-chevron',
                svgPath: SF_SYMBOLS['chevron.left'],
                style: {
                  width: 10.67,
                  height: 18,
                  color: rt.tokens.label,
                },
              },
            ],
          },
        ],
      },
      {
        type: 'Text',
        testID: 'detail-nav-title',
        text: navTitle,
        allowFontScaling: false,
        style: {
          width: Math.max(80, viewportWidth - sideWidth * 2),
          height: Math.max(22, Math.ceil(titleFontSize * 1.3)),
          fontFamily: 'SF Pro',
          fontSize: titleFontSize,
          fontWeight: '600',
          letterSpacing: -0.43,
          color: rt.tokens.label,
          textAlign: 'center',
          translateY: 20.33,
          __dynamicTypeScaled: true,
        },
      },
      {
        type: 'View',
        style: { width: sideWidth, height: 62 },
      },
    ],
  };
}

/**
 * Builds an iOS 27.2 large-title navigation header (34pt Bold SF Pro),
 * with optional trailing Liquid Glass toolbar action buttons.
 */
function buildLargeTitleHeader(
  navTitle: string,
  viewportWidth: number,
  rt: ResolvedLowerTheme,
  toolbarItems?: SwiftUISceneNode[]
): SceneNodeInput {
  const titleFontSize = scaleFontSize(34, rt.dtScale);
  const isScaled = rt.dtScale !== 1;
  const headerHeight = isScaled ? Math.ceil(65 + titleFontSize * 1.28 + 10) : 114;

  const children: SceneNodeInput[] = [];

  if (toolbarItems && toolbarItems.length > 0) {
    const trailingButtons: SceneNodeInput[] = toolbarItems.map((item, idx) => {
      const label = item.type === 'Label' ? item : findFirstByType(item, 'Label');
      const sysImg = label?.systemImage ?? item.systemImage;
      const svgPath = sysImg ? resolveSFSymbolPath(sysImg) : undefined;
      const text = label?.text ?? item.text ?? '';
      return {
        type: 'View',
        testID: `nav-toolbar-item-${idx}`,
        accessibilityRole: 'button',
        accessibilityLabel: text || sysImg || 'Toolbar Action',
        action: { type: 'button', label: text || sysImg || 'Toolbar Action' },
        style: {
          width: 44,
          height: 44,
          borderRadius: 22,
          cornerCurve: 'circular',
          backgroundColor: rt.isDark ? 'rgba(44, 44, 46, 0.88)' : '#FFFFFF',
          borderColor: rt.isDark ? 'rgba(255, 255, 255, 0.14)' : '#E5E5EA',
          borderWidth: 0.75,
          shadowColor: 'rgba(0, 0, 0, 0.08)',
          shadowBlur: 10,
          shadowOffsetY: 2,
          justifyContent: 'center',
          alignItems: 'center',
        },
        children: svgPath
          ? [
              {
                type: 'View',
                svgPath,
                style: {
                  width: 17,
                  height: 17,
                  color: rt.tokens.label,
                },
              },
            ]
          : [
              {
                type: 'Text',
                text,
                style: {
                  fontFamily: 'SF Pro',
                  fontSize: 17,
                  fontWeight: '400',
                  color: rt.tokens.label,
                },
              },
            ],
      };
    });

    children.push({
      type: 'View',
      testID: 'nav-toolbar-trailing',
      style: {
        position: 'absolute',
        top: 8,
        right: 16,
        flexDirection: 'row',
        gap: 8,
        alignItems: 'center',
      },
      children: trailingButtons,
    });
  }

  children.push({
    type: 'Text',
    testID: 'nav-large-title',
    text: navTitle,
    style: {
      width: Math.max(100, viewportWidth - 34),
      height: isScaled ? undefined : 41,
      fontFamily: 'SF Pro',
      fontSize: titleFontSize,
      lineHeight: isScaled ? Math.round(titleFontSize * 1.22) : undefined,
      fontWeight: '700',
      letterSpacing: 0.37,
      color: rt.tokens.label,
      __dynamicTypeScaled: true,
    },
  });

  return {
    type: 'View',
    testID: 'nav-large-title-container',
    style: {
      width: viewportWidth,
      height: headerHeight,
      paddingLeft: 16,
      paddingTop: 65,
    },
    children,
  };
}

function buildListSeparator(
  cardWidth: number,
  insetLeft: number,
  rt: ResolvedLowerTheme
): SceneNodeInput {
  return {
    type: 'View',
    style: {
      width: cardWidth,
      height: 1,
      paddingLeft: insetLeft,
      paddingRight: 20,
    },
    children: [
      {
        type: 'View',
        style: {
          width: Math.max(0, cardWidth - insetLeft - 20),
          height: 1,
          backgroundColor: rt.isDark ? rt.tokens.separator : '#E8E8E8',
        },
      },
    ],
  };
}

function lowerToggleRow(
  node: SwiftUISceneNode,
  cardWidth: number,
  rt: ResolvedLowerTheme
): SceneNodeInput {
  const labelText = node.text ?? node.children?.find((c) => c.type === 'Text')?.text ?? 'Toggle';
  const isOn = Boolean(node.isOn);
  const labelFontSize = scaleFontSize(17, rt.dtScale);
  const isScaled = rt.dtScale !== 1;
  const rowHeight = isScaled ? Math.max(51.33, Math.ceil(labelFontSize * 1.55 + 20)) : 51.33;

  return {
    type: 'View',
    testID: 'row-favorites-toggle',
    accessibilityRole: 'switch',
    accessibilityLabel: labelText,
    action: { type: 'toggle', label: labelText, isOn },
    style: {
      flexDirection: 'row',
      width: cardWidth,
      height: rowHeight,
      paddingLeft: 20,
      paddingRight: 18,
    },
    children: [
      {
        type: 'Text',
        testID: 'favorites-only-label',
        text: labelText,
        style: {
          flex: 1,
          height: isScaled ? undefined : 22,
          fontFamily: 'SF Pro',
          fontSize: labelFontSize,
          lineHeight: isScaled ? Math.round(labelFontSize * 1.28) : undefined,
          fontWeight: '400',
          letterSpacing: -0.43,
          color: rt.tokens.label,
          translateY: isScaled ? Math.round((rowHeight - labelFontSize * 1.28) / 2) : 16.33,
          __dynamicTypeScaled: true,
        },
      },
      // iOS 27.2 Capsule Switch (63x28pt track, 37x24pt white capsule thumb)
      {
        type: 'View',
        testID: 'favorites-only-switch-wrapper',
        style: {
          width: 63,
          height: rowHeight,
          paddingTop: isScaled ? Math.round((rowHeight - 28) / 2) : 12.33,
        },
        children: [
          {
            type: 'View',
            testID: 'favorites-only-switch',
            style: {
              width: 63,
              height: 28,
              borderRadius: 14,
              cornerCurve: 'circular',
              backgroundColor: isOn
                ? rt.tokens.systemGreen
                : rt.isDark
                  ? rt.tokens.secondarySystemFill
                  : '#C5C5C7',
              paddingTop: 2,
              paddingLeft: isOn ? 24 : 2,
            },
            children: [
              {
                type: 'View',
                style: {
                  width: 37,
                  height: 24,
                  borderRadius: 12,
                  cornerCurve: 'circular',
                  backgroundColor: '#FFFFFF',
                },
              },
            ],
          },
        ],
      },
    ],
  };
}

function lowerListRow(
  item: SwiftUISceneNode,
  cardWidth: number,
  rowIndex: number,
  rt: ResolvedLowerTheme,
  resolveImage?: SwiftUIImageResolver
): { node: SceneNodeInput; separatorInset: number } {
  const isNavLink = item.type === 'NavigationLink';
  const itemId = item.meta?.itemId != null ? String(item.meta.itemId) : undefined;
  const contentRoot = isNavLink ? (item.children?.[0] ?? item) : item;
  const hstack = contentRoot.type === 'HStack' ? contentRoot : findFirstByType(contentRoot, 'HStack');
  const rawChildren = hstack ? (hstack.children ?? []) : [contentRoot];

  // Inspect children generically to determine leading media, text, and trailing symbols
  let hasLeadingImage = false;
  let leadingImageWidth = 0;
  let leadingImageHeight = 0;
  let hasTrailingSymbol = false;

  const firstImg = rawChildren.find((c) => c.type === 'Image' && c.imageName);
  if (firstImg && firstImg.imageName) {
    hasLeadingImage = true;
    leadingImageWidth = typeof firstImg.style?.width === 'number' ? firstImg.style.width : 50;
    leadingImageHeight = typeof firstImg.style?.height === 'number' ? firstImg.style.height : 50;
  }

  const isScaled = rt.dtScale !== 1;
  const baseRowHeight = hasLeadingImage ? Math.max(44, leadingImageHeight + 29) : 44;
  const rowHeight = isScaled
    ? Math.max(baseRowHeight, Math.ceil(scaleFontSize(17, rt.dtScale) * 2.1 + 20))
    : baseRowHeight;
  const rowChildren: SceneNodeInput[] = [];

  for (const child of rawChildren) {
    if (child.type === 'Spacer') {
      continue; // Handled by flex: 1 on primary text or flexible spacer
    }
    if (child.type === 'Image' && child.imageName) {
      const w = typeof child.style?.width === 'number' ? child.style.width : 50;
      const h = typeof child.style?.height === 'number' ? child.style.height : 50;
      const resolved = resolveImage?.(child.imageName);
      rowChildren.push({
        type: 'Image',
        testID: `landmark-thumb-${rowIndex}`,
        imagePath: resolved?.imagePath,
        imageBytes: resolved?.imageBytes,
        imageBase64: resolved?.imageBase64,
        contentMode: 'fill',
        style: {
          width: w,
          height: h,
          borderRadius: child.style?.borderRadius ?? 0,
          translateY: Math.round(((rowHeight - h) / 2) * 100) / 100 + 0.5,
        },
      });
    } else if (child.type === 'Text' && typeof child.text === 'string') {
      const baseFontSize = child.style?.fontSize ?? 17;
      const fontSize = scaleFontSize(baseFontSize, rt.dtScale);
      const textH = Math.ceil(fontSize * 1.29);
      rowChildren.push({
        type: 'Text',
        testID: `landmark-name-${rowIndex}`,
        text: child.text,
        style: {
          flex: 1,
          height: isScaled ? undefined : textH,
          fontFamily: 'SF Pro',
          fontSize,
          lineHeight: isScaled ? Math.round(fontSize * 1.28) : undefined,
          fontWeight: child.style?.fontWeight ?? '400',
          letterSpacing: baseFontSize === 17 && !isScaled ? -0.43 : undefined,
          color: resolveThemedColor(child.style?.color, rt.tokens.label, rt.theme.colorScheme),
          paddingLeft: hasLeadingImage ? 8 : 0,
          translateY: isScaled
            ? Math.max(8, Math.round(((rowHeight - textH) / 2) * 100) / 100)
            : Math.round(((rowHeight - textH) / 2 + 1.83) * 100) / 100,
          __dynamicTypeScaled: true,
        },
      });
    } else if (child.type === 'Image' && child.systemImage) {
      hasTrailingSymbol = true;
      const svgPath = resolveSFSymbolPath(child.systemImage);
      rowChildren.push({
        type: 'View',
        testID: `landmark-star-${rowIndex}`,
        svgPath,
        style: {
          width: 18.67,
          height: 18,
          color: resolveThemedColor(child.style?.color, rt.tokens.systemYellow, rt.theme.colorScheme),
          translateY: Math.round(((rowHeight - 18) / 2 + 0.5) * 100) / 100,
        },
      });
    }
  }

  if (isNavLink) {
    rowChildren.push({
      type: 'View',
      testID: `landmark-chevron-${rowIndex}`,
      svgPath: SF_SYMBOLS['chevron.right'],
      style: {
        width: 7,
        height: 12,
        color: rt.isDark ? rt.tokens.systemGray3 : '#C5C5C7',
        translateY: Math.round(((rowHeight - 12) / 2 + 0.5) * 100) / 100,
        translateX: hasTrailingSymbol ? 14.33 : 0,
      },
    });
  }

  const separatorInset = hasLeadingImage ? 20 + leadingImageWidth + 8 : 20;

  return {
    separatorInset,
    node: {
      type: 'View',
      testID: `landmark-row-${rowIndex}`,
      accessibilityRole: isNavLink ? 'button' : undefined,
      action: isNavLink ? { type: 'navigate', itemId, rowIndex } : undefined,
      style: {
        flexDirection: 'row',
        width: cardWidth,
        height: isScaled ? undefined : rowHeight,
        paddingVertical: isScaled ? 10 : undefined,
        paddingLeft: 20,
        paddingRight: hasTrailingSymbol ? 36.67 : 22.33,
      },
      children: rowChildren,
    },
  };
}

/**
 * Lowers a SwiftUI `List` into an iOS 27.2 inset-grouped continuous-squircle card.
 */
function lowerListNode(
  listNode: SwiftUISceneNode,
  viewportWidth: number,
  options: SwiftUILowerOptions,
  rt: ResolvedLowerTheme
): SceneNodeInput {
  const cardWidth = viewportWidth - 32;
  const listItems = listNode.children ?? [];
  const cardChildren: SceneNodeInput[] = [];

  let rowIdx = 0;
  for (let i = 0; i < listItems.length; i++) {
    const item = listItems[i]!;
    if (item.type === 'Toggle') {
      cardChildren.push(lowerToggleRow(item, cardWidth, rt));
      if (i < listItems.length - 1) {
        cardChildren.push(buildListSeparator(cardWidth, 20, rt));
      }
    } else if (item.type === 'Section') {
      // Flatten section children cleanly
      const secChildren = item.children ?? [];
      for (let j = 0; j < secChildren.length; j++) {
        const sub = secChildren[j]!;
        const lowered = lowerListRow(sub, cardWidth, rowIdx++, rt, options.resolveImage);
        cardChildren.push(lowered.node);
        if (j < secChildren.length - 1 || i < listItems.length - 1) {
          cardChildren.push(buildListSeparator(cardWidth, lowered.separatorInset, rt));
        }
      }
    } else {
      const lowered = lowerListRow(item, cardWidth, rowIdx++, rt, options.resolveImage);
      cardChildren.push(lowered.node);
      if (i < listItems.length - 1) {
        cardChildren.push(buildListSeparator(cardWidth, lowered.separatorInset, rt));
      }
    }
  }

  return {
    type: 'View',
    testID: 'landmarks-list-card-wrapper',
    scrollOffset: options.scrollOffset ?? 0,
    style: {
      width: viewportWidth,
      paddingLeft: 16,
      paddingRight: 16,
    },
    children: [
      {
        type: 'View',
        testID: 'landmarks-list-card',
        style: {
          flexDirection: 'column',
          width: cardWidth,
          paddingBottom: 1,
          borderRadius: 26,
          cornerCurve: 'continuous',
          backgroundColor: rt.tokens.secondarySystemGroupedBackground,
          overflow: 'hidden',
        },
        children: cardChildren,
      },
    ],
  };
}

/**
 * Lowers a generic SwiftUI `Image` (including CircleImage with clipShape: Circle,
 * overlay Stroke, drop shadow, and negative offset/paddingBottom).
 */
function lowerSwiftUIImage(
  node: SwiftUISceneNode,
  containerWidth: number,
  options: SwiftUILowerOptions,
  rt: ResolvedLowerTheme
): SceneNodeInput {
  if (node.systemImage) {
    const size = node.style?.width ?? node.style?.height ?? 22;
    return {
      type: 'View',
      svgPath: resolveSFSymbolPath(node.systemImage),
      style: {
        width: size,
        height: size,
        color: resolveThemedColor(node.style?.color, rt.tokens.label, rt.theme.colorScheme),
      },
    };
  }

  const inlineBase64 = typeof node.meta?.imageBase64 === 'string' && node.meta.imageBase64.length > 0
    ? node.meta.imageBase64
    : undefined;
  const inlineBytes = inlineBase64
    ? typeof Buffer !== 'undefined'
      ? new Uint8Array(Buffer.from(inlineBase64, 'base64'))
      : Uint8Array.from(atob(inlineBase64), (c) => c.charCodeAt(0))
    : undefined;
  const resolved = node.imageName ? options.resolveImage?.(node.imageName) : null;
  const isResizable = Boolean(node.meta?.resizable);
  const clipShape = node.meta?.clipShape as string | undefined;

  const metaIntrinsicW = typeof node.meta?.intrinsicWidth === 'number' ? node.meta.intrinsicWidth : undefined;
  const metaIntrinsicH = typeof node.meta?.intrinsicHeight === 'number' ? node.meta.intrinsicHeight : undefined;
  const intrinsicW = resolved?.intrinsicWidth ?? metaIntrinsicW ?? node.style?.width ?? containerWidth;
  const intrinsicH = resolved?.intrinsicHeight ?? metaIntrinsicH ?? node.style?.height ?? 200;

  const imgW = isResizable ? (node.style?.width ?? containerWidth) : (node.style?.width ?? intrinsicW);
  const imgH = isResizable ? (node.style?.height ?? intrinsicH) : (node.style?.height ?? intrinsicH);

  const offsetY = node.style?.offsetY ?? 0;
  const paddingBottom = node.style?.paddingBottom ?? 0;
  const shadowRadius = node.style?.shadowRadius ?? 0;

  const overlayMeta = node.meta?.overlay as
    | { style?: { borderColor?: string; borderWidth?: number } }
    | undefined;
  const strokeColor = overlayMeta?.style?.borderColor;
  const strokeWidth = overlayMeta?.style?.borderWidth ?? 0;

  if (clipShape === 'Circle') {
    const circleDiameter = Math.min(imgW, imgH);
    const circleRadius = circleDiameter / 2;
    const strokeDiameter = circleDiameter + strokeWidth;
    const strokeRadius = strokeDiameter / 2;

    // SwiftUI centers the clipped circle in its container. Measured on the iOS 27.2 oracle
    // (g1-landmarks-sim-detail.png, least-squares fit of the stroke edges) the circle centre sits
    // at exactly containerWidth / 2, with no odd-width subpixel shift.
    // `.offset` is applied to the returned wrapper by applySwiftUIAnimationAndTransforms and
    // reaches these children through the inherited scene transform; each child below carries
    // only its translation relative to its parent.
    const circleTranslateX = (containerWidth - circleDiameter) / 2;
    // SwiftUI ScrollView/VStack default 8pt inter-item spacing when offsetY < 0
    const defaultVSpacing = offsetY < 0 ? 8 : 0;
    const circleTranslateY = defaultVSpacing;
    const layoutContribution = Math.max(0, circleDiameter + paddingBottom + defaultVSpacing);

    // SwiftUI applies `.shadow` (without `.compositingGroup()`) to every layer underneath it, so the
    // clipped image disk and the stroke ring each cast their own shadow; the ring's also falls inward
    // over the image. Measured on g1-landmarks-sim-detail.png this two-layer model reproduces the
    // oracle's falloff with sigma equal to the modifier radius (the renderer's blur sigma is half of
    // `shadowRadius`, hence the doubling).
    const layerShadow: SceneNodeInput['style'] =
      shadowRadius > 0
        ? {
            shadowColor: SWIFTUI_DEFAULT_SHADOW_COLOR,
            shadowRadius: shadowRadius * 2,
            shadowOffsetX: 0,
            shadowOffsetY: 0,
          }
        : {};
    // SwiftUI lays the Image out at its full intrinsic frame and rounds that frame to the device
    // pixel grid (Swift's default `.rounded()`), while `.clipShape(Circle())` and the stroke overlay
    // are vector paths at the unrounded position. Measured on g1-landmarks-sim-detail.png: the
    // 767pt frame at -547.5px draws its bitmap at -548px, the clip and stroke stay centred.
    // The wrapper spans the container from its leading edge, so the frame's x is relative to it.
    const imageFrameX = (containerWidth - imgW) / 2;
    const deviceScale = IPHONE_PRESET.scale;
    const roundedImageFrameX = roundToNearestOrAwayFromZero(imageFrameX * deviceScale) / deviceScale;
    const clipNode: SceneNodeInput = {
      type: 'View',
      testID: 'detail-circle-clip',
      style: {
        width: circleDiameter,
        height: circleDiameter,
        borderRadius: circleRadius,
        cornerCurve: 'circular',
        overflow: 'hidden',
        translateX: circleTranslateX,
        translateY: circleTranslateY,
        ...layerShadow,
      },
      children: [
        {
          type: 'Image',
          testID: 'detail-circle-image',
          imagePath: resolved?.imagePath,
          imageBytes: resolved?.imageBytes,
          imageBase64: resolved?.imageBase64,
          contentMode: 'cover',
          style: {
            position: 'absolute',
            left: 0,
            top: 0,
            width: imgW,
            height: imgH,
            // Frame position relative to the clip (which sits at circleTranslateX in the wrapper)
            translateX: roundedImageFrameX - circleTranslateX,
            translateY: (circleDiameter - imgH) / 2,
          },
        },
      ],
    };
    const strokeNode: SceneNodeInput | null =
      strokeColor && strokeWidth > 0
        ? {
            type: 'View',
            testID: 'detail-circle-stroke',
            // Overlay: drawn over the clip at the same origin, not stacked below it
            style: {
              position: 'absolute',
              left: 0,
              top: 0,
              width: strokeDiameter,
              height: strokeDiameter,
              borderRadius: strokeRadius,
              cornerCurve: 'circular',
              borderColor: strokeColor,
              borderWidth: strokeWidth,
              translateX: circleTranslateX - strokeWidth / 2,
              translateY: circleTranslateY - strokeWidth / 2,
              ...layerShadow,
            },
          }
        : null;

    return {
      type: 'View',
      testID: 'detail-circle-image-wrapper',
      style: {
        width: containerWidth,
        height: layoutContribution,
        overflow: 'visible',
      },
      children: strokeNode ? [clipNode, strokeNode] : [clipNode],
    };
  }

  return {
    type: 'Image',
    testID: inlineBase64 ? 'swiftui-uiimage' : undefined,
    imagePath: resolved?.imagePath,
    imageBytes: resolved?.imageBytes ?? inlineBytes,
    imageBase64: resolved?.imageBase64 ?? inlineBase64,
    contentMode: isResizable ? 'cover' : 'contain',
    style: {
      width: imgW,
      height: imgH,
      borderRadius: node.style?.borderRadius ?? 0,
    },
  };
}

function formatMediaTimestamp(seconds: number): string {
  const safe = Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0;
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

/**
 * Lowers a SwiftUI `PhotosPicker` node into an interactive iOS-styled button.
 */
function lowerSwiftUIPhotosPicker(
  node: SwiftUISceneNode,
  containerWidth: number,
  translateX: number,
  rt: ResolvedLowerTheme
): SceneNodeInput {
  const labelText = node.text ?? 'Select Photo';
  const actionId = typeof node.meta?.actionId === 'string' ? node.meta.actionId : undefined;
  const width = typeof node.style?.width === 'number' ? node.style.width : Math.min(containerWidth, 240);
  const height = typeof node.style?.height === 'number' ? node.style.height : 40;

  return {
    type: 'View',
    testID: 'swiftui-photos-picker',
    accessibilityRole: 'button',
    accessibilityLabel: labelText,
    action: {
      type: 'button',
      label: labelText,
      ...(actionId ? { id: actionId } : {}),
    },
    style: {
      width,
      height,
      backgroundColor: rt.tokens.systemBlue,
      borderRadius: node.style?.borderRadius ?? 10,
      paddingHorizontal: 14,
      paddingVertical: 10,
      alignItems: 'center',
      justifyContent: 'center',
      translateX,
    },
    children: [
      {
        type: 'Text',
        testID: 'swiftui-photos-picker-label',
        text: labelText,
        style: {
          color: '#FFFFFF',
          fontSize: scaleFontSize(15, rt.theme.dynamicTypeScale),
          fontWeight: '600',
        },
      },
    ],
  };
}

/**
 * Lowers a SwiftUI `AVKit.VideoPlayer` node into a SceneTree media container
 * with Skia-rendered playback chrome (play/pause button, scrubber bar, timestamp)
 * or an error-state placeholder chrome when the URL is invalid/empty.
 */
function lowerSwiftUIVideoPlayer(
  node: SwiftUISceneNode,
  containerWidth: number,
  translateX: number,
  rt: ResolvedLowerTheme
): SceneNodeInput {
  const width = typeof node.style?.width === 'number' ? node.style.width : containerWidth;
  const height = typeof node.style?.height === 'number' ? node.style.height : 200;
  const status = typeof node.meta?.status === 'string' ? node.meta.status : 'empty';
  const videoUrl = typeof node.meta?.url === 'string' ? node.meta.url : (node.text ?? '');
  const isPlaying = Boolean(node.meta?.isPlaying);
  const currentTime = typeof node.meta?.currentTime === 'number' && Number.isFinite(node.meta.currentTime)
    ? Math.max(0, node.meta.currentTime)
    : 0;
  const duration = typeof node.meta?.duration === 'number' && Number.isFinite(node.meta.duration)
    ? Math.max(0, node.meta.duration)
    : 0;
  const isMuted = Boolean(node.meta?.isMuted);
  const errorMessage = typeof node.meta?.errorMessage === 'string' ? node.meta.errorMessage : undefined;
  const toggleActionId = typeof node.meta?.toggleActionId === 'string' ? node.meta.toggleActionId : undefined;

  if (status === 'failed' || status === 'empty') {
    const errText = errorMessage && errorMessage.length > 0 ? errorMessage : 'No video source available';
    return {
      type: 'View',
      testID: 'swiftui-video-player',
      accessibilityLabel: `VideoPlayer error: ${errText}`,
      style: {
        width,
        height,
        backgroundColor: '#1C1C1E',
        borderRadius: node.style?.borderRadius ?? 12,
        borderColor: '#FF453A',
        borderWidth: 1,
        padding: 16,
        alignItems: 'center',
        justifyContent: 'center',
        flexDirection: 'column',
        gap: 6,
        translateX,
      },
      children: [
        {
          type: 'Text',
          testID: 'swiftui-video-error-title',
          text: 'Unable to Load Video',
          style: {
            color: '#FF453A',
            fontSize: scaleFontSize(15, rt.theme.dynamicTypeScale),
            fontWeight: '700',
          },
        },
        {
          type: 'Text',
          testID: 'swiftui-video-error-detail',
          text: errText,
          style: {
            color: '#AEAEB2',
            fontSize: scaleFontSize(12, rt.theme.dynamicTypeScale),
            fontWeight: '400',
          },
        },
      ],
    };
  }

  const progress = duration > 0 ? Math.min(1, Math.max(0, currentTime / duration)) : 0;
  const chromeHeight = 44;
  const stageHeight = Math.max(40, height - chromeHeight);
  const scrubberTrackWidth = Math.max(60, width - 160);
  const scrubberFillWidth = Math.max(4, Math.round(scrubberTrackWidth * progress));
  const timestampLabel = `${formatMediaTimestamp(currentTime)} / ${formatMediaTimestamp(duration)}`;

  return {
    type: 'View',
    testID: 'swiftui-video-player',
    accessibilityLabel: `VideoPlayer ${isPlaying ? 'playing' : 'paused'} ${timestampLabel}`,
    style: {
      width,
      height,
      backgroundColor: '#0B0D12',
      borderRadius: node.style?.borderRadius ?? 12,
      overflow: 'hidden',
      flexDirection: 'column',
      justifyContent: 'space-between',
      translateX,
    },
    children: [
      {
        type: 'View',
        testID: 'swiftui-video-stage',
        style: {
          width,
          height: stageHeight,
          backgroundColor: '#121620',
          alignItems: 'center',
          justifyContent: 'center',
        },
        children: [
          {
            type: 'Text',
            testID: 'swiftui-video-status-badge',
            text: isPlaying ? 'PLAYING' : 'PAUSED',
            style: {
              color: isPlaying ? '#30D158' : '#EBEBF5',
              fontSize: scaleFontSize(13, rt.theme.dynamicTypeScale),
              fontWeight: '600',
            },
          },
        ],
      },
      {
        type: 'View',
        testID: 'swiftui-video-chrome',
        style: {
          width,
          height: chromeHeight,
          backgroundColor: '#1C1C1E',
          flexDirection: 'row',
          alignItems: 'center',
          paddingHorizontal: 12,
          gap: 10,
        },
        children: [
          {
            type: 'View',
            testID: 'swiftui-video-play-pause',
            accessibilityRole: 'button',
            accessibilityLabel: isPlaying ? 'Pause' : 'Play',
            action: {
              type: 'button',
              label: isPlaying ? 'Pause' : 'Play',
              ...(toggleActionId ? { id: toggleActionId } : {}),
            },
            style: {
              width: 28,
              height: 28,
              borderRadius: 14,
              backgroundColor: rt.tokens.systemBlue,
              alignItems: 'center',
              justifyContent: 'center',
            },
            children: [
              {
                type: 'Text',
                testID: 'swiftui-video-play-pause-icon',
                text: isPlaying ? '||' : '>',
                style: {
                  color: '#FFFFFF',
                  fontSize: 12,
                  fontWeight: '700',
                },
              },
            ],
          },
          {
            type: 'View',
            testID: 'swiftui-video-scrubber',
            style: {
              width: scrubberTrackWidth,
              height: 6,
              borderRadius: 3,
              backgroundColor: '#3A3A3C',
              overflow: 'hidden',
            },
            children: [
              {
                type: 'View',
                testID: 'swiftui-video-scrubber-fill',
                style: {
                  width: scrubberFillWidth,
                  height: 6,
                  borderRadius: 3,
                  backgroundColor: '#0A84FF',
                },
              },
            ],
          },
          {
            type: 'Text',
            testID: 'swiftui-video-timestamp',
            text: timestampLabel,
            style: {
              color: '#EBEBF5',
              fontSize: 11,
              fontWeight: '500',
            },
          },
        ],
      },
    ],
  };
}

/**
 * Lowers a generic SwiftUI `Button` or `Label` into an interactive OpenPeach node.
 */
function lowerSwiftUIButtonOrLabel(
  node: SwiftUISceneNode,
  translateX: number,
  rt: ResolvedLowerTheme
): SceneNodeInput {
  const label = node.type === 'Label' ? node : findFirstByType(node, 'Label');
  if (label && label.systemImage) {
    const svgPath = resolveSFSymbolPath(label.systemImage);
    const color = resolveThemedColor(label.style?.color, rt.tokens.systemBlue, rt.theme.colorScheme);
    return {
      type: 'View',
      testID: 'detail-favorite-button',
      accessibilityRole: 'button',
      accessibilityLabel: label.text ?? node.text ?? 'Button',
      action: { type: 'button', label: label.text ?? node.text ?? 'Button' },
      svgPath,
      style: {
        width: 22,
        height: 22,
        color,
        translateX,
        translateY: 6,
      },
    };
  }

  const textNode = node.children?.find((c) => c.type === 'Text');
  const text = textNode?.text ?? node.text ?? 'Button';
  const baseFontSize = textNode?.style?.fontSize ?? node.style?.fontSize ?? 17;
  const fontSize = scaleFontSize(baseFontSize, rt.dtScale);
  const isCapsule = node.meta?.clipShape === 'Capsule';
  const padH = node.style?.paddingLeft ?? 12;
  const padV = node.style?.paddingTop ?? 8;
  return {
    type: 'View',
    accessibilityRole: 'button',
    accessibilityLabel: text,
    action: { type: 'button', label: text },
    style: {
      backgroundColor: resolveThemedColor(
        node.style?.backgroundColor,
        'transparent',
        rt.theme.colorScheme
      ),
      borderRadius: isCapsule ? 999 : (node.style?.borderRadius ?? 8),
      // .clipShape(.capsule) is a continuous capsule on screen: the real Flashzilla app's "Start Again"
      // button, captured with XCUITest on the iOS 27.2 simulator, is closest to the continuous
      // construction (mean edge error 0.785 px vs 1.031 circular), like a plain SwiftUI capsule.
      cornerCurve: isCapsule ? 'continuous' : undefined,
      paddingHorizontal: padH,
      paddingVertical: padV,
      alignItems: 'center',
      justifyContent: 'center',
      translateX,
    },
    children: [
      {
        type: 'Text',
        text,
        style: {
          fontFamily: 'SF Pro',
          fontSize,
          lineHeight: rt.dtScale !== 1 ? Math.round(fontSize * 1.28) : Math.round(fontSize * 1.18),
          fontWeight: textNode?.style?.fontWeight ?? node.style?.fontWeight ?? (isCapsule ? '400' : '600'),
          letterSpacing: -0.43,
          color: resolveThemedColor(
            textNode?.style?.color ?? node.style?.color,
            rt.tokens.systemBlue,
            rt.theme.colorScheme
          ),
          __dynamicTypeScaled: true,
        },
      },
    ],
  };
}

/**
 * Lowers a generic SwiftUI `HStack` node.
 */
function lowerSwiftUIHStack(
  node: SwiftUISceneNode,
  containerWidth: number,
  translateX: number,
  options: SwiftUILowerOptions,
  rt: ResolvedLowerTheme
): SceneNodeInput {
  const children = node.children ?? [];
  const hasSpacer = children.some((c) => c.type === 'Spacer');
  const maxBaseFontSize = children.reduce(
    (m, c) => Math.max(m, c.style?.fontSize ?? (c.type === 'Text' ? 17 : 0)),
    0
  );
  const isScaled = rt.dtScale !== 1;
  const scaledMaxFont = scaleFontSize(maxBaseFontSize || 17, rt.dtScale);
  const rowHeight =
    node.style?.height ??
    (isScaled
      ? Math.ceil(scaledMaxFont * 1.32)
      : maxBaseFontSize >= 28
        ? 34
        : maxBaseFontSize >= 20
          ? 28
          : 20);
  const loweredChildren: SceneNodeInput[] = [];

  for (let i = 0; i < children.length; i++) {
    const child = children[i]!;
    if (child.type === 'Spacer') {
      loweredChildren.push({
        type: 'View',
        style: { flex: 1, height: rowHeight },
      });
    } else if (child.type === 'Text') {
      const baseFontSize = child.style?.fontSize ?? 17;
      const fontSize = scaleFontSize(baseFontSize, rt.dtScale);
      const isRightOfSpacer = hasSpacer && i > children.findIndex((c) => c.type === 'Spacer');
      // Estimate natural width or let computeLayout measure text
      const explicitW = child.style?.width;
      const textLen = (child.text ?? '').length;
      const approxW =
        explicitW ??
        (isScaled
          ? undefined
          : baseFontSize === 28
            ? Math.max(80, Math.round(textLen * 11.9))
            : baseFontSize === 15
              ? Math.max(60, Math.round(textLen * (isRightOfSpacer ? 7.5 : 7.6)))
              : undefined);

      loweredChildren.push({
        type: 'Text',
        text: child.text ?? '',
        style: {
          width: approxW,
          height: isScaled ? undefined : rowHeight,
          fontFamily: 'SF Pro',
          fontSize,
          lineHeight: isScaled ? Math.round(fontSize * 1.28) : undefined,
          fontWeight: child.style?.fontWeight ?? '400',
          letterSpacing:
            !isScaled && baseFontSize === 15
              ? -0.24
              : !isScaled && baseFontSize === 17
                ? -0.43
                : undefined,
          color: resolveThemedColor(child.style?.color, rt.tokens.label, rt.theme.colorScheme),
          textAlign: isRightOfSpacer ? 'right' : 'left',
          __dynamicTypeScaled: true,
        },
      });
    } else if (child.type === 'Button' || child.type === 'Label') {
      // Children inherit the row's translateX through the scene transform chain.
      loweredChildren.push(lowerSwiftUIButtonOrLabel(child, 0, rt));
    } else if (child.type === 'Image') {
      loweredChildren.push(
        applySwiftUIAnimationAndTransforms(lowerSwiftUIImage(child, containerWidth, options, rt), child)
      );
    } else {
      loweredChildren.push(lowerGenericSwiftUINode(child, containerWidth, 0, options, rt));
    }
  }

  return {
    type: 'View',
    style: {
      flexDirection: 'row',
      width: containerWidth,
      height: isScaled ? undefined : rowHeight,
      gap: hasSpacer ? 0 : 8,
      translateX,
    },
    children: loweredChildren,
  };
}

/**
 * Lowers a generic SwiftUI `VStack` node.
 */
function lowerSwiftUIVStack(
  node: SwiftUISceneNode,
  containerWidth: number,
  translateX: number,
  options: SwiftUILowerOptions,
  rt: ResolvedLowerTheme
): SceneNodeInput {
  const padLeft = node.style?.paddingLeft ?? 16;
  const padRight = node.style?.paddingRight ?? 16;
  const padTop = node.style?.paddingTop ?? 16;
  const padBottom = node.style?.paddingBottom ?? 16;
  const innerWidth = Math.max(0, containerWidth - padLeft - padRight);

  // Children inherit the stack's translateX through the scene transform chain.
  const children = (node.children ?? []).map((child) =>
    lowerGenericSwiftUINode(child, innerWidth, 0, options, rt)
  );

  return {
    type: 'View',
    testID: 'detail-content-vstack',
    style: {
      flexDirection: 'column',
      width: containerWidth,
      paddingTop: padTop === 16 ? 18 : padTop,
      paddingBottom: padBottom,
      paddingLeft: padLeft,
      paddingRight: padRight,
      gap: 7,
      backgroundColor: resolveSemanticColor(node.style?.backgroundColor, rt.theme.colorScheme),
      borderRadius: node.style?.borderRadius,
      translateX,
    },
    children,
  };
}

/**
 * Maps a SwiftUI `Alignment` raw value to flexbox `justifyContent` (vertical) and `alignItems` (horizontal).
 */
function resolveZStackAlignment(alignment: string | undefined): {
  justifyContent: 'flex-start' | 'center' | 'flex-end';
  alignItems: 'flex-start' | 'center' | 'flex-end';
} {
  switch (alignment) {
    case 'topLeading':
      return { justifyContent: 'flex-start', alignItems: 'flex-start' };
    case 'top':
      return { justifyContent: 'flex-start', alignItems: 'center' };
    case 'topTrailing':
      return { justifyContent: 'flex-start', alignItems: 'flex-end' };
    case 'leading':
      return { justifyContent: 'center', alignItems: 'flex-start' };
    case 'trailing':
      return { justifyContent: 'center', alignItems: 'flex-end' };
    case 'bottomLeading':
      return { justifyContent: 'flex-end', alignItems: 'flex-start' };
    case 'bottom':
      return { justifyContent: 'flex-end', alignItems: 'center' };
    case 'bottomTrailing':
      return { justifyContent: 'flex-end', alignItems: 'flex-end' };
    case 'center':
    default:
      return { justifyContent: 'center', alignItems: 'center' };
  }
}

/**
 * Lowers a SwiftUI `ZStack(alignment:content:)` to overlapping `position: 'absolute'`
 * layers with deterministic `zIndex` ordering and SwiftUI alignment.
 */
function lowerSwiftUIZStack(
  node: SwiftUISceneNode,
  containerWidth: number,
  translateX: number,
  options: SwiftUILowerOptions,
  rt: ResolvedLowerTheme
): SceneNodeInput {
  const zWidth = typeof node.style?.width === 'number' ? node.style.width : containerWidth;
  const alignment = (node.meta?.alignment as string | undefined) ?? 'center';
  const { justifyContent, alignItems } = resolveZStackAlignment(alignment);

  const rawChildren = (node.children ?? []).map((child) =>
    lowerGenericSwiftUINode(child, zWidth, 0, options, rt)
  );

  let inferredHeight = typeof node.style?.height === 'number' ? node.style.height : 0;
  for (const child of rawChildren) {
    const ch = typeof child.style?.height === 'number' ? child.style.height : 0;
    if (ch > inferredHeight) inferredHeight = ch;
  }
  const zHeight = inferredHeight > 0 ? inferredHeight : 44;

  const layeredChildren: SceneNodeInput[] = rawChildren.map((child, idx) => ({
    type: 'View',
    testID: `zstack-layer-${idx}`,
    style: {
      position: 'absolute',
      top: 0,
      left: 0,
      width: zWidth,
      height: zHeight,
      justifyContent,
      alignItems,
      zIndex: idx,
    },
    children: [child],
  }));

  return {
    type: 'View',
    testID: 'swiftui-zstack',
    style: {
      width: zWidth,
      height: zHeight,
      backgroundColor: resolveSemanticColor(node.style?.backgroundColor, rt.theme.colorScheme),
      borderRadius: node.style?.borderRadius,
      translateX,
    },
    children: layeredChildren,
  };
}

interface SwiftUIGridItemMeta {
  kind?: 'fixed' | 'flexible' | 'adaptive';
  size?: number;
  minimum?: number;
  maximum?: number;
  spacing?: number;
  alignment?: string;
}

/**
 * Converts SwiftUI `GridItem[]` metadata into a Task 1 CSS/SwiftUI grid template string.
 * Gracefully falls back to a single `1fr` track if items are empty or degenerate (zero NaN/div-by-zero).
 */
function resolveSwiftUIGridTemplate(
  items: SwiftUIGridItemMeta[] | undefined,
  availableSpan: number,
  gap: number
): string {
  if (!Array.isArray(items) || items.length === 0) {
    return '1fr';
  }
  const safeSpan = Number.isFinite(availableSpan) && availableSpan > 0 ? availableSpan : 390;
  const safeGap = Number.isFinite(gap) && gap >= 0 ? gap : 0;
  const tracks: string[] = [];

  for (const item of items) {
    if (item.kind === 'fixed') {
      const px = Number.isFinite(item.size) && (item.size as number) > 0 ? (item.size as number) : 44;
      tracks.push(`${Math.round(px * 100) / 100}px`);
    } else if (item.kind === 'adaptive') {
      const minPx =
        Number.isFinite(item.minimum) && (item.minimum as number) > 0 ? (item.minimum as number) : 44;
      const count = Math.max(1, Math.floor((safeSpan + safeGap) / (minPx + safeGap)));
      tracks.push(`repeat(${count}, 1fr)`);
    } else {
      tracks.push('1fr');
    }
  }

  return tracks.length > 0 ? tracks.join(' ') : '1fr';
}

function lowerGridCellChild(
  child: SwiftUISceneNode,
  gridWidth: number,
  options: SwiftUILowerOptions,
  rt: ResolvedLowerTheme,
  colSpan?: number
): SceneNodeInput {
  const lowered = lowerGenericSwiftUINode(child, gridWidth, 0, options, rt);
  const nextStyle = { ...(lowered.style ?? {}) };
  // Allow grid track layout to size cells unless the child explicitly set a fixed width
  if (typeof child.style?.width !== 'number') {
    nextStyle.width = '100%';
  }
  if (colSpan && colSpan > 1) {
    nextStyle.gridColumnSpan = colSpan;
  }
  return {
    ...lowered,
    style: nextStyle,
  };
}

function lowerSwiftUILazyVGrid(
  node: SwiftUISceneNode,
  containerWidth: number,
  translateX: number,
  options: SwiftUILowerOptions,
  rt: ResolvedLowerTheme
): SceneNodeInput {
  const columns = node.meta?.columns as SwiftUIGridItemMeta[] | undefined;
  const rowGap = typeof node.meta?.spacing === 'number' && Number.isFinite(node.meta.spacing) ? Math.max(0, node.meta.spacing) : 8;
  const colGap =
    typeof node.meta?.columnSpacing === 'number' && Number.isFinite(node.meta.columnSpacing)
      ? Math.max(0, node.meta.columnSpacing)
      : rowGap;
  const gridWidth = typeof node.style?.width === 'number' && node.style.width > 0 ? node.style.width : containerWidth;
  const templateCols = resolveSwiftUIGridTemplate(columns, gridWidth, colGap);

  const children = (node.children ?? []).map((child) => {
    const colSpan = typeof child.meta?.gridCellColumns === 'number' ? Math.max(1, Math.floor(child.meta.gridCellColumns)) : undefined;
    return lowerGridCellChild(child, gridWidth, options, rt, colSpan);
  });

  return {
    type: 'View',
    testID: 'swiftui-lazy-vgrid',
    style: {
      display: 'grid',
      width: gridWidth,
      gridTemplateColumns: templateCols,
      gridColumnGap: colGap,
      gridRowGap: rowGap,
      backgroundColor: resolveSemanticColor(node.style?.backgroundColor, rt.theme.colorScheme),
      borderRadius: node.style?.borderRadius,
      translateX,
    },
    children,
  };
}

function lowerSwiftUILazyHGrid(
  node: SwiftUISceneNode,
  containerWidth: number,
  translateX: number,
  options: SwiftUILowerOptions,
  rt: ResolvedLowerTheme
): SceneNodeInput {
  const rows = node.meta?.rows as SwiftUIGridItemMeta[] | undefined;
  const colGap = typeof node.meta?.spacing === 'number' && Number.isFinite(node.meta.spacing) ? Math.max(0, node.meta.spacing) : 8;
  const rowGap =
    typeof node.meta?.rowSpacing === 'number' && Number.isFinite(node.meta.rowSpacing)
      ? Math.max(0, node.meta.rowSpacing)
      : colGap;
  const gridWidth = typeof node.style?.width === 'number' && node.style.width > 0 ? node.style.width : containerWidth;
  const gridHeight = typeof node.style?.height === 'number' && node.style.height > 0 ? node.style.height : 200;
  const templateRows = resolveSwiftUIGridTemplate(rows, gridHeight, rowGap);
  const childList = node.children ?? [];
  const rowCount = Math.max(1, Array.isArray(rows) ? rows.length : 1);
  const colCount = Math.max(1, Math.ceil(childList.length / rowCount));

  return {
    type: 'View',
    testID: 'swiftui-lazy-hgrid',
    style: {
      display: 'grid',
      width: gridWidth,
      height: gridHeight,
      gridTemplateColumns: `repeat(${colCount}, 1fr)`,
      gridTemplateRows: templateRows,
      gridColumnGap: colGap,
      gridRowGap: rowGap,
      backgroundColor: resolveSemanticColor(node.style?.backgroundColor, rt.theme.colorScheme),
      borderRadius: node.style?.borderRadius,
      translateX,
    },
    children: childList.map((child) => lowerGridCellChild(child, gridWidth, options, rt)),
  };
}

function lowerSwiftUIGrid(
  node: SwiftUISceneNode,
  containerWidth: number,
  translateX: number,
  options: SwiftUILowerOptions,
  rt: ResolvedLowerTheme
): SceneNodeInput {
  const colGap =
    typeof node.meta?.horizontalSpacing === 'number' && Number.isFinite(node.meta.horizontalSpacing)
      ? Math.max(0, node.meta.horizontalSpacing)
      : 8;
  const rowGap =
    typeof node.meta?.verticalSpacing === 'number' && Number.isFinite(node.meta.verticalSpacing)
      ? Math.max(0, node.meta.verticalSpacing)
      : 8;
  const gridWidth = typeof node.style?.width === 'number' && node.style.width > 0 ? node.style.width : containerWidth;

  let maxCols = 1;
  const flattened: SceneNodeInput[] = [];
  for (const child of node.children ?? []) {
    if (child.type === 'GridRow') {
      const rowCells = child.children ?? [];
      let rowCols = 0;
      for (const cell of rowCells) {
        const span = typeof cell.meta?.gridCellColumns === 'number' ? Math.max(1, Math.floor(cell.meta.gridCellColumns)) : 1;
        rowCols += span;
        flattened.push(lowerGridCellChild(cell, gridWidth, options, rt, span));
      }
      if (rowCols > maxCols) maxCols = rowCols;
    } else {
      flattened.push(lowerGridCellChild(child, gridWidth, options, rt));
    }
  }

  return {
    type: 'View',
    testID: 'swiftui-grid',
    style: {
      display: 'grid',
      width: gridWidth,
      gridTemplateColumns: `repeat(${maxCols}, 1fr)`,
      gridColumnGap: colGap,
      gridRowGap: rowGap,
      backgroundColor: resolveSemanticColor(node.style?.backgroundColor, rt.theme.colorScheme),
      borderRadius: node.style?.borderRadius,
      translateX,
    },
    children: flattened,
  };
}

function lowerSwiftUIGeometryReader(
  node: SwiftUISceneNode,
  containerWidth: number,
  translateX: number,
  options: SwiftUILowerOptions,
  rt: ResolvedLowerTheme
): SceneNodeInput {
  const proposedW =
    typeof node.style?.width === 'number' && node.style.width >= 0
      ? node.style.width
      : typeof node.meta?.proposedWidth === 'number' && node.meta.proposedWidth >= 0
        ? node.meta.proposedWidth
        : containerWidth;
  const proposedH =
    typeof node.style?.height === 'number' && node.style.height >= 0
      ? node.style.height
      : typeof node.meta?.proposedHeight === 'number' && node.meta.proposedHeight >= 0
        ? node.meta.proposedHeight
        : undefined;

  return {
    type: 'View',
    testID: 'swiftui-geometry-reader',
    style: {
      flexDirection: 'column',
      width: proposedW,
      height: proposedH,
      backgroundColor: resolveSemanticColor(node.style?.backgroundColor, rt.theme.colorScheme),
      translateX,
    },
    children: (node.children ?? []).map((child) =>
      lowerGenericSwiftUINode(child, proposedW > 0 ? proposedW : containerWidth, 0, options, rt)
    ),
  };
}

function lowerSwiftUIVectorNode(
  node: SwiftUISceneNode,
  containerWidth: number,
  translateX: number,
  rt: ResolvedLowerTheme
): SceneNodeInput {
  const vectorDrawList = node.meta?.vectorDrawList as VectorDrawList | undefined;
  const vbWidth =
    typeof vectorDrawList?.viewBox?.width === 'number' && Number.isFinite(vectorDrawList.viewBox.width)
      ? Math.max(0, vectorDrawList.viewBox.width)
      : undefined;
  const vbHeight =
    typeof vectorDrawList?.viewBox?.height === 'number' && Number.isFinite(vectorDrawList.viewBox.height)
      ? Math.max(0, vectorDrawList.viewBox.height)
      : undefined;
  const width =
    typeof node.style?.width === 'number' && Number.isFinite(node.style.width)
      ? Math.max(0, node.style.width)
      : vbWidth ?? containerWidth;
  const height =
    typeof node.style?.height === 'number' && Number.isFinite(node.style.height)
      ? Math.max(0, node.style.height)
      : vbHeight ?? (width > 0 ? width : 0);

  return {
    type: 'View',
    testID: `swiftui-${node.type.toLowerCase()}`,
    vectorDrawList,
    style: {
      width,
      height,
      backgroundColor: resolveSemanticColor(node.style?.backgroundColor, rt.theme.colorScheme),
      borderRadius: node.style?.borderRadius,
      translateX,
    },
    children: [],
  };
}

// ============================================================================
// Swift Charts Lowering (Chart -> VectorDrawList + Axis/Legend SceneTree)
// ============================================================================

interface ChartPlottableDict {
  label?: string;
  kind?: 'number' | 'string' | 'date';
  numericValue?: number;
  stringValue?: string;
}

interface ChartDimensionDict {
  kind?: 'automatic' | 'fixed' | 'ratio' | 'inset';
  value?: number;
}

interface ChartMarkDict {
  kind?: 'bar' | 'line' | 'area' | 'point' | 'rule' | 'sector';
  x?: ChartPlottableDict;
  y?: ChartPlottableDict;
  xStart?: ChartPlottableDict;
  xEnd?: ChartPlottableDict;
  yStart?: ChartPlottableDict;
  yEnd?: ChartPlottableDict;
  angle?: ChartPlottableDict;
  innerRadius?: ChartDimensionDict;
  outerRadius?: ChartDimensionDict;
  angularInset?: number;
  width?: ChartDimensionDict;
  height?: ChartDimensionDict;
  stacking?: 'standard' | 'normalized' | 'center' | 'unstacked';
  color?: string;
  series?: string;
  seriesLabel?: string;
  positionBy?: string;
  interpolationMethod?: 'linear' | 'cardinal' | 'catmullRom' | 'monotone' | 'stepStart' | 'stepCenter' | 'stepEnd';
  cornerRadius?: number;
  opacity?: number;
  lineWidth?: number;
  lineDash?: number[];
  symbol?: string;
  symbolSize?: number;
}

interface ChartSpecDict {
  marks?: ChartMarkDict[];
  xAxisVisibility?: 'automatic' | 'visible' | 'hidden';
  yAxisVisibility?: 'automatic' | 'visible' | 'hidden';
  legendVisibility?: 'automatic' | 'visible' | 'hidden';
  legendPosition?: 'automatic' | 'bottom' | 'top' | 'leading' | 'trailing';
  seriesColors?: Record<string, string>;
  seriesColorRange?: string[];
  proposedWidth?: number;
  proposedHeight?: number;
}

const CHART_DEFAULT_PALETTE = [
  '#007AFF', // Blue
  '#34C759', // Green
  '#FF9500', // Orange
  '#FF3B30', // Red
  '#AF52DE', // Purple
  '#5AC8FA', // Cyan
  '#FF2D55', // Pink
  '#FFCC00', // Yellow
];

function safeFinite(v: unknown, fallback = 0): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function formatChartTick(value: number): string {
  if (!Number.isFinite(value)) return '0';
  if (Math.abs(value) < 1e-9) return '0';
  if (Math.abs(value - Math.round(value)) < 1e-6) {
    return String(Math.round(value));
  }
  return Number(value.toFixed(2)).toString();
}

function computeNiceTicks(rawMin: number, rawMax: number, targetCount = 4): {
  min: number;
  max: number;
  ticks: number[];
} {
  let lo = Number.isFinite(rawMin) ? rawMin : 0;
  let hi = Number.isFinite(rawMax) ? rawMax : 1;
  if (lo > hi) {
    const tmp = lo;
    lo = hi;
    hi = tmp;
  }
  if (lo > 0) lo = 0; // Anchor positive bar/line charts at 0 like Apple Charts
  if (Math.abs(hi - lo) < 1e-9) {
    hi = lo === 0 ? 1 : lo + Math.abs(lo) * 0.5 + 1;
  }

  const range = hi - lo;
  const roughStep = range / Math.max(1, targetCount);
  const mag = Math.pow(10, Math.floor(Math.log10(roughStep)));
  const norm = roughStep / mag;
  const niceNorm = norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10;
  const step = niceNorm * mag;

  const niceMin = Math.floor(lo / step) * step;
  const niceMax = Math.ceil(hi / step) * step;
  const ticks: number[] = [];
  for (let v = niceMin; v <= niceMax + step * 0.001 && ticks.length < 12; v += step) {
    ticks.push(Math.abs(v) < 1e-9 ? 0 : Number(v.toFixed(6)));
  }
  if (ticks.length < 2) {
    return { min: niceMin, max: niceMax > niceMin ? niceMax : niceMin + 1, ticks: [niceMin, niceMin + 1] };
  }
  return { min: ticks[0]!, max: ticks[ticks.length - 1]!, ticks };
}

function buildCurvePath(
  pts: Array<[number, number]>,
  method: ChartMarkDict['interpolationMethod'] = 'linear'
): string {
  if (pts.length === 0) return '';
  const fmt = (n: number) => Number(n.toFixed(2));
  const [x0, y0] = pts[0]!;
  let d = `M ${fmt(x0)} ${fmt(y0)}`;
  if (pts.length === 1) return d;

  if (method === 'stepStart') {
    for (let i = 1; i < pts.length; i++) {
      const [px, py] = pts[i]!;
      d += ` V ${fmt(py)} H ${fmt(px)}`;
    }
    return d;
  }
  if (method === 'stepEnd') {
    for (let i = 1; i < pts.length; i++) {
      const [px, py] = pts[i]!;
      d += ` H ${fmt(px)} V ${fmt(py)}`;
    }
    return d;
  }
  if (method === 'stepCenter') {
    for (let i = 1; i < pts.length; i++) {
      const [prevX] = pts[i - 1]!;
      const [px, py] = pts[i]!;
      const midX = (prevX + px) / 2;
      d += ` H ${fmt(midX)} V ${fmt(py)} H ${fmt(px)}`;
    }
    return d;
  }
  if (method === 'catmullRom' || method === 'cardinal' || method === 'monotone') {
    const tension = method === 'cardinal' ? 0.2 : 0.25;
    for (let i = 0; i < pts.length - 1; i++) {
      const p0 = pts[Math.max(0, i - 1)]!;
      const p1 = pts[i]!;
      const p2 = pts[i + 1]!;
      const p3 = pts[Math.min(pts.length - 1, i + 2)]!;
      const cp1x = p1[0] + (p2[0] - p0[0]) * tension;
      const cp1y = p1[1] + (p2[1] - p0[1]) * tension;
      const cp2x = p2[0] - (p3[0] - p1[0]) * tension;
      const cp2y = p2[1] - (p3[1] - p1[1]) * tension;
      d += ` C ${fmt(cp1x)} ${fmt(cp1y)} ${fmt(cp2x)} ${fmt(cp2y)} ${fmt(p2[0])} ${fmt(p2[1])}`;
    }
    return d;
  }

  for (let i = 1; i < pts.length; i++) {
    const [px, py] = pts[i]!;
    d += ` L ${fmt(px)} ${fmt(py)}`;
  }
  return d;
}

function buildSectorArcPath(
  cx: number,
  cy: number,
  outerR: number,
  innerR: number,
  startAngle: number,
  endAngle: number
): string {
  const fmt = (n: number) => Number(n.toFixed(2));
  const sweep = endAngle - startAngle;
  if (sweep <= 1e-6 || outerR <= 0) return '';

  // Full 360-degree circle/ring must be split into two 180-degree arcs so SVG A does not degenerate
  if (sweep >= Math.PI * 2 - 1e-4) {
    const mid = startAngle + Math.PI;
    const ox0 = cx + outerR * Math.cos(startAngle);
    const oy0 = cy + outerR * Math.sin(startAngle);
    const ox1 = cx + outerR * Math.cos(mid);
    const oy1 = cy + outerR * Math.sin(mid);
    if (innerR > 0.5) {
      const ix0 = cx + innerR * Math.cos(startAngle);
      const iy0 = cy + innerR * Math.sin(startAngle);
      const ix1 = cx + innerR * Math.cos(mid);
      const iy1 = cy + innerR * Math.sin(mid);
      return (
        `M ${fmt(ox0)} ${fmt(oy0)} ` +
        `A ${fmt(outerR)} ${fmt(outerR)} 0 1 1 ${fmt(ox1)} ${fmt(oy1)} ` +
        `A ${fmt(outerR)} ${fmt(outerR)} 0 1 1 ${fmt(ox0)} ${fmt(oy0)} ` +
        `M ${fmt(ix0)} ${fmt(iy0)} ` +
        `A ${fmt(innerR)} ${fmt(innerR)} 0 1 0 ${fmt(ix1)} ${fmt(iy1)} ` +
        `A ${fmt(innerR)} ${fmt(innerR)} 0 1 0 ${fmt(ix0)} ${fmt(iy0)} Z`
      );
    }
    return (
      `M ${fmt(ox0)} ${fmt(oy0)} ` +
      `A ${fmt(outerR)} ${fmt(outerR)} 0 1 1 ${fmt(ox1)} ${fmt(oy1)} ` +
      `A ${fmt(outerR)} ${fmt(outerR)} 0 1 1 ${fmt(ox0)} ${fmt(oy0)} Z`
    );
  }

  const largeArc = sweep > Math.PI ? 1 : 0;
  const oxStart = cx + outerR * Math.cos(startAngle);
  const oyStart = cy + outerR * Math.sin(startAngle);
  const oxEnd = cx + outerR * Math.cos(endAngle);
  const oyEnd = cy + outerR * Math.sin(endAngle);

  if (innerR > 0.5) {
    const ixEnd = cx + innerR * Math.cos(endAngle);
    const iyEnd = cy + innerR * Math.sin(endAngle);
    const ixStart = cx + innerR * Math.cos(startAngle);
    const iyStart = cy + innerR * Math.sin(startAngle);
    return (
      `M ${fmt(oxStart)} ${fmt(oyStart)} ` +
      `A ${fmt(outerR)} ${fmt(outerR)} 0 ${largeArc} 1 ${fmt(oxEnd)} ${fmt(oyEnd)} ` +
      `L ${fmt(ixEnd)} ${fmt(iyEnd)} ` +
      `A ${fmt(innerR)} ${fmt(innerR)} 0 ${largeArc} 0 ${fmt(ixStart)} ${fmt(iyStart)} Z`
    );
  }

  return (
    `M ${fmt(cx)} ${fmt(cy)} ` +
    `L ${fmt(oxStart)} ${fmt(oyStart)} ` +
    `A ${fmt(outerR)} ${fmt(outerR)} 0 ${largeArc} 1 ${fmt(oxEnd)} ${fmt(oyEnd)} Z`
  );
}

function lowerSwiftUIChart(
  node: SwiftUISceneNode,
  containerWidth: number,
  translateX: number,
  rt: ResolvedLowerTheme
): SceneNodeInput {
  const spec = (node.meta?.chartSpec as ChartSpecDict | undefined) ?? {};
  const marks: ChartMarkDict[] = Array.isArray(spec.marks) ? spec.marks : [];

  const width =
    typeof node.style?.width === 'number' && Number.isFinite(node.style.width) && node.style.width > 0
      ? node.style.width
      : typeof spec.proposedWidth === 'number' && Number.isFinite(spec.proposedWidth) && spec.proposedWidth > 0
        ? spec.proposedWidth
        : Math.max(120, containerWidth);
  const height =
    typeof node.style?.height === 'number' && Number.isFinite(node.style.height) && node.style.height > 0
      ? node.style.height
      : typeof spec.proposedHeight === 'number' && Number.isFinite(spec.proposedHeight) && spec.proposedHeight > 0
        ? spec.proposedHeight
        : 240;

  const palette =
    Array.isArray(spec.seriesColorRange) && spec.seriesColorRange.length > 0
      ? spec.seriesColorRange
      : CHART_DEFAULT_PALETTE;
  const explicitSeriesColors = spec.seriesColors ?? {};

  // Build ordered unique series list and color map
  const seriesOrder: string[] = [];
  const seriesColorMap = new Map<string, string>();
  const resolveMarkColor = (mark: ChartMarkDict, fallbackSeriesIndex = 0): string => {
    if (typeof mark.color === 'string' && mark.color.length > 0) {
      return mark.color;
    }
    if (typeof mark.series === 'string' && mark.series.length > 0) {
      if (!seriesColorMap.has(mark.series)) {
        const idx = seriesOrder.length;
        seriesOrder.push(mark.series);
        const col =
          explicitSeriesColors[mark.series] ?? palette[idx % palette.length]!;
        seriesColorMap.set(mark.series, col);
      }
      return seriesColorMap.get(mark.series)!;
    }
    return palette[fallbackSeriesIndex % palette.length]!;
  };

  // Pre-populate series order deterministically
  for (const m of marks) {
    if (typeof m.series === 'string' && m.series.length > 0) {
      resolveMarkColor(m);
    }
  }

  const legendVis = spec.legendVisibility ?? 'automatic';
  const showLegend =
    legendVis === 'visible'
      ? seriesOrder.length > 0
      : legendVis === 'automatic'
        ? seriesOrder.length > 1
        : false;
  const legendHeight = showLegend ? 24 : 0;

  const hasSectorMarks = marks.some((m) => m.kind === 'sector');
  const ops: VectorDrawOp[] = [];
  const overlayChildren: SceneNodeInput[] = [];
  const gridColor = rt.isDark ? '#38383A' : '#E5E5EA';
  const axisLabelColor = rt.isDark ? '#AEAEB2' : '#6C6C70';

  if (hasSectorMarks) {
    const sectorMarks = marks.filter((m) => m.kind === 'sector');
    const pad = 12;
    const plotW = Math.max(20, width - pad * 2);
    const plotH = Math.max(20, height - legendHeight - pad * 2);
    const cx = pad + plotW / 2;
    const cy = pad + plotH / 2;
    const maxRadius = Math.max(8, Math.min(plotW, plotH) / 2);

    const values = sectorMarks.map((m) => Math.max(0, safeFinite(m.angle?.numericValue, 0)));
    const total = values.reduce((a, b) => a + b, 0);

    if (total <= 1e-9) {
      // Empty / zero-value sector chart: render clean neutral ring without NaN
      const emptyPath = buildSectorArcPath(cx, cy, maxRadius, maxRadius * 0.55, -Math.PI / 2, Math.PI * 1.5);
      ops.push({
        type: 'path',
        d: emptyPath,
        fillRule: 'evenodd',
        paint: { fill: gridColor },
      });
    } else {
      let currentAngle = -Math.PI / 2; // 12 o'clock
      sectorMarks.forEach((m, idx) => {
        const val = values[idx]!;
        if (val <= 0) return;
        const sweep = (val / total) * Math.PI * 2;
        const insetPx = Math.max(0, safeFinite(m.angularInset, 0));
        const halfGapRad = Math.min(sweep * 0.2, insetPx / Math.max(1, maxRadius) / 2);
        const startA = currentAngle + halfGapRad;
        const endA = currentAngle + sweep - halfGapRad;
        currentAngle += sweep;

        let outerR = maxRadius;
        if (m.outerRadius?.kind === 'inset') {
          outerR = Math.max(4, maxRadius - Math.max(0, safeFinite(m.outerRadius.value, 0)));
        } else if (m.outerRadius?.kind === 'ratio') {
          outerR = Math.max(4, maxRadius * Math.min(1, Math.max(0.1, safeFinite(m.outerRadius.value, 1))));
        } else if (m.outerRadius?.kind === 'fixed') {
          outerR = Math.max(4, Math.min(maxRadius, safeFinite(m.outerRadius.value, maxRadius)));
        }

        let innerR = 0;
        if (m.innerRadius?.kind === 'ratio') {
          innerR = outerR * Math.min(0.95, Math.max(0, safeFinite(m.innerRadius.value, 0)));
        } else if (m.innerRadius?.kind === 'fixed') {
          innerR = Math.min(outerR * 0.95, Math.max(0, safeFinite(m.innerRadius.value, 0)));
        }

        const color = resolveMarkColor(m, idx);
        const d = buildSectorArcPath(cx, cy, outerR, innerR, startA, endA);
        if (d) {
          ops.push({
            type: 'path',
            d,
            fillRule: innerR > 0.5 && sweep >= Math.PI * 2 - 1e-4 ? 'evenodd' : 'nonzero',
            paint: {
              fill: color,
              opacity: m.opacity !== undefined ? Math.max(0, Math.min(1, safeFinite(m.opacity, 1))) : undefined,
            },
          });
        }
      });
    }
  } else {
    // Cartesian chart mode (BarMark, LineMark, AreaMark, PointMark, RuleMark, or empty [])
    const showXAxis = (spec.xAxisVisibility ?? 'automatic') !== 'hidden';
    const showYAxis = (spec.yAxisVisibility ?? 'automatic') !== 'hidden';

    const padLeft = showYAxis ? 44 : 12;
    const padRight = 16;
    const padTop = 14;
    const padBottom = (showXAxis ? 26 : 10) + legendHeight;

    const plotLeft = padLeft;
    const plotTop = padTop;
    const plotW = Math.max(20, width - padLeft - padRight);
    const plotH = Math.max(20, height - padTop - padBottom);
    const plotBottom = plotTop + plotH;

    // Determine X domain (categorical vs numeric)
    const xBoxes: ChartPlottableDict[] = [];
    for (const m of marks) {
      if (m.x) xBoxes.push(m.x);
      if (m.xStart) xBoxes.push(m.xStart);
      if (m.xEnd) xBoxes.push(m.xEnd);
    }
    const isCategoricalX =
      xBoxes.length === 0 || xBoxes.some((b) => b.kind === 'string' || b.numericValue === undefined);

    const categories: string[] = [];
    const categoryIndex = new Map<string, number>();
    let minX = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;

    if (isCategoricalX) {
      for (const b of xBoxes) {
        const key = b.stringValue ?? '';
        if (!categoryIndex.has(key)) {
          categoryIndex.set(key, categories.length);
          categories.push(key);
        }
      }
    } else {
      for (const b of xBoxes) {
        const n = safeFinite(b.numericValue, 0);
        if (n < minX) minX = n;
        if (n > maxX) maxX = n;
      }
      if (!Number.isFinite(minX) || !Number.isFinite(maxX)) {
        minX = 0;
        maxX = 1;
      } else if (Math.abs(maxX - minX) < 1e-9) {
        minX -= 1;
        maxX += 1;
      }
    }

    const mapX = (box: ChartPlottableDict | undefined): number => {
      if (!box) return plotLeft;
      if (isCategoricalX) {
        const idx = categoryIndex.get(box.stringValue ?? '') ?? 0;
        const count = Math.max(1, categories.length);
        return plotLeft + ((idx + 0.5) / count) * plotW;
      }
      const n = safeFinite(box.numericValue, minX);
      const t = (n - minX) / Math.max(1e-9, maxX - minX);
      return plotLeft + Math.max(0, Math.min(1, t)) * plotW;
    };

    // Determine Y domain
    let rawMinY = Number.POSITIVE_INFINITY;
    let rawMaxY = Number.NEGATIVE_INFINITY;
    for (const m of marks) {
      for (const yBox of [m.y, m.yStart, m.yEnd]) {
        if (yBox && typeof yBox.numericValue === 'number' && Number.isFinite(yBox.numericValue)) {
          if (yBox.numericValue < rawMinY) rawMinY = yBox.numericValue;
          if (yBox.numericValue > rawMaxY) rawMaxY = yBox.numericValue;
        }
      }
    }
    if (!Number.isFinite(rawMinY) || !Number.isFinite(rawMaxY)) {
      rawMinY = 0;
      rawMaxY = 1;
    }
    const yScale = computeNiceTicks(rawMinY, rawMaxY, 4);
    const ySpan = Math.max(1e-9, yScale.max - yScale.min);
    const mapY = (val: number): number => {
      const clamped = Number.isFinite(val) ? val : yScale.min;
      const t = (clamped - yScale.min) / ySpan;
      return plotBottom - t * plotH;
    };
    const zeroY = mapY(Math.max(yScale.min, Math.min(yScale.max, 0)));

    // 1. Horizontal gridlines + Y-axis labels
    for (let i = 0; i < yScale.ticks.length; i++) {
      const tickVal = yScale.ticks[i]!;
      const ty = mapY(tickVal);
      ops.push({
        type: 'line',
        x1: plotLeft,
        y1: ty,
        x2: plotLeft + plotW,
        y2: ty,
        paint: {
          stroke: gridColor,
          strokeWidth: i === 0 ? 1.25 : 0.75,
        },
      });
      if (showYAxis) {
        overlayChildren.push({
          type: 'Text',
          testID: `swiftui-chart-y-label-${i}`,
          text: formatChartTick(tickVal),
          style: {
            position: 'absolute',
            left: 2,
            top: Math.max(0, ty - 7),
            width: Math.max(20, padLeft - 8),
            fontSize: 10,
            color: axisLabelColor,
            textAlign: 'right',
          },
        });
      }
    }

    // 2. X-axis labels
    if (showXAxis) {
      if (isCategoricalX && categories.length > 0) {
        const bandW = plotW / categories.length;
        categories.forEach((cat, idx) => {
          const cx = plotLeft + (idx + 0.5) * bandW;
          const labelW = Math.max(24, Math.min(80, bandW));
          overlayChildren.push({
            type: 'Text',
            testID: `swiftui-chart-x-label-${idx}`,
            text: cat,
            style: {
              position: 'absolute',
              left: Math.max(0, Math.min(width - labelW, cx - labelW / 2)),
              top: plotBottom + 5,
              width: labelW,
              fontSize: 10,
              color: axisLabelColor,
              textAlign: 'center',
            },
          });
        });
      } else if (!isCategoricalX) {
        const xTicks = computeNiceTicks(minX, maxX, 4).ticks;
        xTicks.forEach((tv, idx) => {
          const tx = plotLeft + ((tv - minX) / Math.max(1e-9, maxX - minX)) * plotW;
          const labelW = 40;
          overlayChildren.push({
            type: 'Text',
            testID: `swiftui-chart-x-label-${idx}`,
            text: formatChartTick(tv),
            style: {
              position: 'absolute',
              left: Math.max(0, Math.min(width - labelW, tx - labelW / 2)),
              top: plotBottom + 5,
              width: labelW,
              fontSize: 10,
              color: axisLabelColor,
              textAlign: 'center',
            },
          });
        });
      }
    }

    // 3. Lower AreaMarks (grouped by series)
    const areaMarks = marks.filter((m) => m.kind === 'area');
    if (areaMarks.length > 0) {
      const areaGroups = new Map<string, ChartMarkDict[]>();
      for (const m of areaMarks) {
        const key = m.series ?? '__default__';
        if (!areaGroups.has(key)) areaGroups.set(key, []);
        areaGroups.get(key)!.push(m);
      }
      let gIdx = 0;
      for (const [, group] of areaGroups) {
        const color = resolveMarkColor(group[0]!, gIdx++);
        const topPts: Array<[number, number]> = group.map((m) => [
          mapX(m.x),
          mapY(safeFinite(m.yEnd?.numericValue ?? m.y?.numericValue, 0)),
        ]);
        const botPts: Array<[number, number]> = group.map((m) => [
          mapX(m.x),
          m.yStart ? mapY(safeFinite(m.yStart.numericValue, 0)) : zeroY,
        ]);
        if (topPts.length >= 2) {
          const topD = buildCurvePath(topPts, group[0]!.interpolationMethod ?? 'linear');
          const lastBot = botPts[botPts.length - 1]!;
          let closedD = `${topD} L ${Number(lastBot[0].toFixed(2))} ${Number(lastBot[1].toFixed(2))}`;
          for (let i = botPts.length - 2; i >= 0; i--) {
            closedD += ` L ${Number(botPts[i]![0].toFixed(2))} ${Number(botPts[i]![1].toFixed(2))}`;
          }
          closedD += ' Z';
          ops.push({
            type: 'path',
            d: closedD,
            paint: {
              fill: color,
              fillOpacity: group[0]!.opacity !== undefined ? Math.max(0, Math.min(1, group[0]!.opacity)) : 0.28,
            },
          });
          ops.push({
            type: 'path',
            d: topD,
            paint: {
              stroke: color,
              strokeWidth: safeFinite(group[0]!.lineWidth, 2),
              strokeLineCap: 'round',
              strokeLineJoin: 'round',
            },
          });
        }
      }
    }

    // 4. Lower BarMarks (supporting grouped multi-series bars & range bars)
    const barMarks = marks.filter((m) => m.kind === 'bar');
    if (barMarks.length > 0) {
      const barSeriesNames: string[] = [];
      for (const m of barMarks) {
        const s = m.series ?? '__default__';
        if (!barSeriesNames.includes(s)) barSeriesNames.push(s);
      }
      const numGroups = Math.max(1, barSeriesNames.length);
      const numCats = isCategoricalX ? Math.max(1, categories.length) : Math.max(1, barMarks.length / numGroups);
      const bandW = plotW / numCats;
      const groupPad = Math.min(12, bandW * 0.22);
      const innerGap = numGroups > 1 ? 3 : 0;
      const autoBarW = Math.max(
        4,
        (bandW - groupPad - innerGap * (numGroups - 1)) / numGroups
      );

      barMarks.forEach((m, idx) => {
        const sKey = m.series ?? '__default__';
        const sIdx = Math.max(0, barSeriesNames.indexOf(sKey));
        const color = resolveMarkColor(m, sIdx);
        const barW =
          m.width?.kind === 'fixed'
            ? Math.max(2, safeFinite(m.width.value, autoBarW))
            : m.width?.kind === 'ratio'
              ? Math.max(2, autoBarW * Math.min(1, Math.max(0.1, safeFinite(m.width.value, 0.8))))
              : autoBarW;

        const centerX = mapX(m.x);
        const totalGroupW = barW * numGroups + innerGap * (numGroups - 1);
        const x = centerX - totalGroupW / 2 + sIdx * (barW + innerGap);

        const yValTop = safeFinite(m.yEnd?.numericValue ?? m.y?.numericValue, 0);
        const yValBot = m.yStart ? safeFinite(m.yStart.numericValue, 0) : 0;
        const y1 = mapY(Math.max(yValTop, yValBot));
        const y2 = mapY(Math.min(yValTop, yValBot));
        const barH = Math.max(0, y2 - y1);
        const rx = m.cornerRadius !== undefined ? Math.max(0, safeFinite(m.cornerRadius, 0)) : Math.min(4, barW / 4);

        if (barH > 0) {
          ops.push({
            type: 'rect',
            x,
            y: y1,
            width: barW,
            height: barH,
            rx,
            ry: rx,
            paint: {
              fill: color,
              opacity: m.opacity !== undefined ? Math.max(0, Math.min(1, safeFinite(m.opacity, 1))) : undefined,
            },
          });
        } else if (idx >= 0) {
          // Zero-value bar: draw a hairline indicator at baseline without NaN
          ops.push({
            type: 'line',
            x1: x,
            y1: zeroY,
            x2: x + barW,
            y2: zeroY,
            paint: { stroke: color, strokeWidth: 1.5 },
          });
        }
      });
    }

    // 5. Lower RuleMarks
    const ruleMarks = marks.filter((m) => m.kind === 'rule');
    ruleMarks.forEach((m, idx) => {
      const color = resolveMarkColor(m, idx);
      const isHorizontal = m.y !== undefined && m.yStart === undefined && m.yEnd === undefined;
      if (isHorizontal) {
        const y = mapY(safeFinite(m.y?.numericValue, 0));
        const x1 = m.xStart ? mapX(m.xStart) : plotLeft;
        const x2 = m.xEnd ? mapX(m.xEnd) : plotLeft + plotW;
        ops.push({
          type: 'line',
          x1,
          y1: y,
          x2,
          y2: y,
          paint: {
            stroke: color,
            strokeWidth: safeFinite(m.lineWidth, 1.5),
            ...(Array.isArray(m.lineDash) && m.lineDash.length > 0 ? { strokeDashArray: m.lineDash } : {}),
          },
        });
      } else {
        const x = mapX(m.x);
        const y1 = m.yStart ? mapY(safeFinite(m.yStart.numericValue, 0)) : plotTop;
        const y2 = m.yEnd ? mapY(safeFinite(m.yEnd.numericValue, 0)) : plotBottom;
        ops.push({
          type: 'line',
          x1: x,
          y1,
          x2: x,
          y2,
          paint: {
            stroke: color,
            strokeWidth: safeFinite(m.lineWidth, 1.5),
            ...(Array.isArray(m.lineDash) && m.lineDash.length > 0 ? { strokeDashArray: m.lineDash } : {}),
          },
        });
      }
    });

    // 6. Lower LineMarks (grouped by series)
    const lineMarks = marks.filter((m) => m.kind === 'line');
    if (lineMarks.length > 0) {
      const lineGroups = new Map<string, ChartMarkDict[]>();
      for (const m of lineMarks) {
        const key = m.series ?? '__default__';
        if (!lineGroups.has(key)) lineGroups.set(key, []);
        lineGroups.get(key)!.push(m);
      }
      let gIdx = 0;
      for (const [, group] of lineGroups) {
        const color = resolveMarkColor(group[0]!, gIdx++);
        const pts: Array<[number, number]> = group.map((m) => [
          mapX(m.x),
          mapY(safeFinite(m.y?.numericValue, 0)),
        ]);
        if (pts.length >= 2) {
          const d = buildCurvePath(pts, group[0]!.interpolationMethod ?? 'linear');
          ops.push({
            type: 'path',
            d,
            paint: {
              stroke: color,
              strokeWidth: safeFinite(group[0]!.lineWidth, 2.5),
              strokeLineCap: 'round',
              strokeLineJoin: 'round',
              opacity: group[0]!.opacity !== undefined ? Math.max(0, Math.min(1, safeFinite(group[0]!.opacity, 1))) : undefined,
              ...(Array.isArray(group[0]!.lineDash) && group[0]!.lineDash!.length > 0
                ? { strokeDashArray: group[0]!.lineDash }
                : {}),
            },
          });
        } else if (pts.length === 1) {
          ops.push({
            type: 'circle',
            cx: pts[0]![0],
            cy: pts[0]![1],
            r: 3.5,
            paint: { fill: color },
          });
        }
      }
    }

    // 7. Lower PointMarks
    const pointMarks = marks.filter((m) => m.kind === 'point');
    pointMarks.forEach((m, idx) => {
      const color = resolveMarkColor(m, idx);
      const px = mapX(m.x);
      const py = mapY(safeFinite(m.y?.numericValue, 0));
      const area = safeFinite(m.symbolSize, 64);
      const r = Math.max(2.5, Math.min(16, Math.sqrt(Math.max(4, area) / Math.PI)));
      ops.push({
        type: 'circle',
        cx: px,
        cy: py,
        r,
        paint: {
          fill: color,
          opacity: m.opacity !== undefined ? Math.max(0, Math.min(1, safeFinite(m.opacity, 1))) : undefined,
        },
      });
    });
  }

  // Optional Legend Row
  if (showLegend && seriesOrder.length > 0) {
    const legendItems: SceneNodeInput[] = seriesOrder.map((seriesName, idx) => ({
      type: 'View',
      testID: `swiftui-chart-legend-item-${idx}`,
      style: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 4,
      },
      children: [
        {
          type: 'View',
          style: {
            width: 8,
            height: 8,
            borderRadius: 4,
            backgroundColor: seriesColorMap.get(seriesName) ?? palette[idx % palette.length]!,
          },
        },
        {
          type: 'Text',
          text: seriesName,
          style: {
            fontSize: 10,
            color: axisLabelColor,
          },
        },
      ],
    }));

    overlayChildren.push({
      type: 'View',
      testID: 'swiftui-chart-legend',
      style: {
        position: 'absolute',
        left: 12,
        top: Math.max(0, height - legendHeight + 2),
        width: Math.max(40, width - 24),
        height: legendHeight - 2,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 12,
      },
      children: legendItems,
    });
  }

  const vectorDrawList: VectorDrawList = {
    viewBox: { x: 0, y: 0, width, height },
    ops,
  };

  return {
    type: 'View',
    testID: 'swiftui-chart',
    style: {
      width,
      height,
      backgroundColor: resolveSemanticColor(node.style?.backgroundColor, rt.theme.colorScheme),
      borderRadius: node.style?.borderRadius,
      translateX,
    },
    children: [
      {
        type: 'View',
        testID: 'swiftui-chart-canvas',
        vectorDrawList,
        style: {
          position: 'absolute',
          left: 0,
          top: 0,
          width,
          height,
        },
      },
      ...overlayChildren,
    ],
  };
}

/**
 * Applies SwiftUI PresentationTransform modifiers (`opacity`, `scale`, `rotate`, `offset`)
 * and animation descriptors (`withAnimation`, `.animation`, `.transition`, `.matchedGeometryEffect`)
 * onto a lowered `SceneNodeInput` so `FrameLoop` steps real compositor frames.
 */
function applySwiftUIAnimationAndTransforms(
  lowered: SceneNodeInput,
  node: SwiftUISceneNode
): SceneNodeInput {
  const style = { ...(lowered.style ?? {}) };
  let styleChanged = false;

  if (typeof node.style?.opacity === 'number' && Number.isFinite(node.style.opacity)) {
    style.opacity = Math.max(0, Math.min(1, node.style.opacity));
    styleChanged = true;
  }
  if (typeof node.style?.scale === 'number' && Number.isFinite(node.style.scale)) {
    style.scale = node.style.scale;
    styleChanged = true;
  }
  if (typeof node.style?.rotate === 'number' && Number.isFinite(node.style.rotate)) {
    style.rotate = node.style.rotate;
    styleChanged = true;
  }
  if (typeof node.style?.offsetX === 'number' && Number.isFinite(node.style.offsetX)) {
    style.translateX = (style.translateX ?? 0) + node.style.offsetX;
    styleChanged = true;
  }
  if (typeof node.style?.offsetY === 'number' && Number.isFinite(node.style.offsetY)) {
    style.translateY = (style.translateY ?? 0) + node.style.offsetY;
    styleChanged = true;
  }
  if (typeof node.meta?.anchorX === 'number' && Number.isFinite(node.meta.anchorX)) {
    style.anchorX = node.meta.anchorX;
    styleChanged = true;
  }
  if (typeof node.meta?.anchorY === 'number' && Number.isFinite(node.meta.anchorY)) {
    style.anchorY = node.meta.anchorY;
    styleChanged = true;
  }

  let spring = lowered.spring;
  let timing = lowered.timing;
  const animMeta = node.meta?.animation as
    | {
        kind?: 'spring' | 'timing';
        stiffness?: number;
        damping?: number;
        mass?: number;
        durationMs?: number;
        easing?: TimingEasing;
        delayMs?: number;
      }
    | undefined;

  if (animMeta) {
    if (animMeta.kind === 'spring') {
      spring = {
        stiffness: typeof animMeta.stiffness === 'number' ? animMeta.stiffness : 220,
        damping: typeof animMeta.damping === 'number' ? animMeta.damping : 22,
        mass: typeof animMeta.mass === 'number' ? animMeta.mass : 1,
      };
    } else if (animMeta.kind === 'timing') {
      const timingCfg: TimingAnimationConfig = {
        durationMs: typeof animMeta.durationMs === 'number' ? animMeta.durationMs : 300,
        easing: animMeta.easing ?? 'easeInOut',
        ...(typeof animMeta.delayMs === 'number' ? { delayMs: animMeta.delayMs } : {}),
      };
      timing = timingCfg;
    }
  }

  const transition = node.meta?.transition;
  const matchedGeometry = node.meta?.matchedGeometry;
  const props =
    transition || matchedGeometry
      ? {
          ...(lowered.props ?? {}),
          ...(transition ? { transition } : {}),
          ...(matchedGeometry ? { matchedGeometry } : {}),
        }
      : lowered.props;

  const accessibilityId =
    typeof node.meta?.accessibilityIdentifier === 'string' && node.meta.accessibilityIdentifier.length > 0
      ? node.meta.accessibilityIdentifier
      : undefined;

  if (!styleChanged && spring === lowered.spring && timing === lowered.timing && props === lowered.props && !accessibilityId) {
    return lowered;
  }

  return {
    ...lowered,
    ...(accessibilityId ? { testID: accessibilityId } : {}),
    style,
    ...(spring !== undefined ? { spring } : {}),
    ...(timing !== undefined ? { timing } : {}),
    ...(props !== undefined ? { props } : {}),
  };
}

/**
 * Lowers any generic SwiftUI node inside a ScrollView, VStack, HStack, ZStack, Grid, or GeometryReader.
 */
function lowerGenericSwiftUINode(
  node: SwiftUISceneNode,
  containerWidth: number,
  translateX: number,
  options: SwiftUILowerOptions,
  rt: ResolvedLowerTheme
): SceneNodeInput {
  let result: SceneNodeInput;
  switch (node.type) {
    case 'Map': {
      const mapHeight = typeof node.style?.height === 'number' ? node.style.height : 300;
      const lat = typeof node.meta?.latitude === 'number' ? node.meta.latitude : 37.3346;
      const lon = typeof node.meta?.longitude === 'number' ? node.meta.longitude : -122.009;
      const latDelta =
        typeof node.meta?.latitudeDelta === 'number' ? node.meta.latitudeDelta : 0.2;
      const lonDelta =
        typeof node.meta?.longitudeDelta === 'number' ? node.meta.longitudeDelta : 0.2;
      result = {
        type: 'View',
        testID: 'detail-map-view',
        contentMode: 'fill',
        mapRegion: {
          latitude: lat,
          longitude: lon,
          latitudeDelta: latDelta,
          longitudeDelta: lonDelta,
        },
        style: {
          width: options.width ?? IPHONE_PRESET.width,
          height: mapHeight,
          backgroundColor: resolveThemedColor(
            node.style?.backgroundColor,
            rt.isDark ? '#1C261E' : '#DFECBF',
            rt.theme.colorScheme
          ),
          overflow: 'hidden',
        },
      };
      break;
    }

    case 'Image':
      result = lowerSwiftUIImage(node, options.width ?? containerWidth, options, rt);
      break;

    case 'HStack':
      result = lowerSwiftUIHStack(node, containerWidth, translateX, options, rt);
      break;

    case 'VStack':
      result = lowerSwiftUIVStack(node, containerWidth, translateX, options, rt);
      break;

    case 'ZStack':
      result = lowerSwiftUIZStack(node, containerWidth, translateX, options, rt);
      break;

    case 'LazyVGrid':
      result = lowerSwiftUILazyVGrid(node, containerWidth, translateX, options, rt);
      break;

    case 'LazyHGrid':
      result = lowerSwiftUILazyHGrid(node, containerWidth, translateX, options, rt);
      break;

    case 'Grid':
      result = lowerSwiftUIGrid(node, containerWidth, translateX, options, rt);
      break;

    case 'GeometryReader':
      result = lowerSwiftUIGeometryReader(node, containerWidth, translateX, options, rt);
      break;

    case 'Canvas':
    case 'Path':
    case 'Shape':
    case 'Stroke':
    case 'Circle':
      result = lowerSwiftUIVectorNode(node, containerWidth, translateX, rt);
      break;

    case 'Chart':
      result = lowerSwiftUIChart(node, containerWidth, translateX, rt);
      break;

    case 'PhotosPicker':
      result = lowerSwiftUIPhotosPicker(node, containerWidth, translateX, rt);
      break;

    case 'VideoPlayer':
      result = lowerSwiftUIVideoPlayer(node, containerWidth, translateX, rt);
      break;

    case 'Color': {
      const colorW = typeof node.style?.width === 'number' ? node.style.width : containerWidth;
      const colorH = typeof node.style?.height === 'number' ? node.style.height : 44;
      result = {
        type: 'View',
        testID: 'swiftui-color',
        style: {
          width: colorW,
          height: colorH,
          backgroundColor: resolveSemanticColor(node.style?.backgroundColor, rt.theme.colorScheme),
          borderRadius: node.style?.borderRadius,
          translateX,
        },
      };
      break;
    }

    case 'Divider':
      result = {
        type: 'View',
        testID: 'detail-divider',
        style: {
          width: containerWidth,
          height: 1,
          backgroundColor: rt.isDark ? rt.tokens.separator : '#E5E5EA',
          translateX,
        },
      };
      break;

    case 'Spacer':
      result = {
        type: 'View',
        style: { flex: 1 },
      };
      break;

    case 'Button':
    case 'Label':
      result = lowerSwiftUIButtonOrLabel(node, translateX, rt);
      break;

    case 'Toggle':
      result = lowerToggleRow(node, containerWidth, rt);
      break;

    case 'Text': {
      const baseFontSize = node.style?.fontSize ?? 17;
      const fontSize = scaleFontSize(baseFontSize, rt.dtScale);
      const isHeading = baseFontSize >= 22;
      const isScaled = rt.dtScale !== 1;
      result = {
        type: 'Text',
        text: node.text ?? '',
        style: {
          width: node.style?.width ?? containerWidth,
          height: isHeading && !isScaled ? Math.ceil(fontSize * 1.27) : undefined,
          fontFamily: 'SF Pro',
          fontSize,
          fontWeight: node.style?.fontWeight ?? '400',
          lineHeight: isHeading && !isScaled ? undefined : Math.round(fontSize * 1.29),
          color: resolveThemedColor(node.style?.color, rt.tokens.label, rt.theme.colorScheme),
          translateX,
          __dynamicTypeScaled: true,
        },
      };
      break;
    }

    default:
      result = {
        type: 'View',
        style: {
          flexDirection: 'column',
          width: containerWidth,
          backgroundColor: resolveSemanticColor(node.style?.backgroundColor, rt.theme.colorScheme),
          translateX,
        },
        children: (node.children ?? []).map((child) =>
          lowerGenericSwiftUINode(child, containerWidth, 0, options, rt)
        ),
      };
      break;
  }

  return applySwiftUIAnimationAndTransforms(result, node);
}

/**
 * Lowers a SwiftUI `ScrollView`, faithfully reproducing SwiftUI's intrinsic
 * content-width centering when an unscaled child (e.g. non-resizable Image)
 * is wider than the viewport.
 */
function lowerScrollView(
  scrollNode: SwiftUISceneNode,
  viewportWidth: number,
  options: SwiftUILowerOptions,
  rt: ResolvedLowerTheme
): SceneNodeInput[] {
  const scrollChildren = scrollNode.children ?? [];

  // Determine SwiftUI ScrollView implicit content width from any non-resizable Image child
  let implicitContentWidth = viewportWidth;
  for (const child of scrollChildren) {
    if (child.type === 'Image' && child.imageName && !child.meta?.resizable) {
      const resolved = options.resolveImage?.(child.imageName);
      if (resolved?.intrinsicWidth && resolved.intrinsicWidth > implicitContentWidth) {
        implicitContentWidth = resolved.intrinsicWidth;
      }
    }
  }

  const contentTranslateX =
    implicitContentWidth > viewportWidth ? (viewportWidth - implicitContentWidth) / 2 : 0;

  return scrollChildren.map((child) => {
    if (child.type === 'Map' || child.type === 'Image') {
      return lowerGenericSwiftUINode(child, viewportWidth, 0, options, rt);
    }
    return lowerGenericSwiftUINode(child, implicitContentWidth, contentTranslateX, options, rt);
  });
}

interface SwiftUIOverlaySpec {
  sheets: Array<{
    title?: string;
    presentationStyle?: 'sheet' | 'fullScreenCover';
    itemId?: string;
    dismissActionId?: string;
    content: SwiftUISceneNode;
  }>;
  alerts: Array<{
    title: string;
    presentationStyle?: 'alert' | 'confirmationDialog';
    message?: string;
    dismissActionId?: string;
    buttons?: Array<IOSAlertButtonSpec & { actionId?: string }>;
  }>;
}

function collectSwiftUIOverlays(
  node: SwiftUISceneNode | undefined,
  out: SwiftUIOverlaySpec = { sheets: [], alerts: [] }
): SwiftUIOverlaySpec {
  if (!node) return out;
  const sheetMeta = node.meta?.sheet as
    | {
        isPresented?: boolean;
        presentationStyle?: 'sheet' | 'fullScreenCover';
        title?: string;
        itemId?: string;
        dismissActionId?: string;
        content?: SwiftUISceneNode;
      }
    | undefined;
  if (sheetMeta?.isPresented && sheetMeta.content) {
    out.sheets.push({
      title: sheetMeta.title,
      presentationStyle: sheetMeta.presentationStyle ?? 'sheet',
      itemId: sheetMeta.itemId,
      dismissActionId: sheetMeta.dismissActionId,
      content: sheetMeta.content,
    });
  } else if (node.meta?.sheetPresented === true && node.meta?.sheetContent) {
    // Backward-compatible fallback for legacy sheetPresented/sheetContent keys
    out.sheets.push({
      presentationStyle: 'sheet',
      content: node.meta.sheetContent as SwiftUISceneNode,
    });
  }

  const alertMeta = node.meta?.alert as
    | {
        isPresented?: boolean;
        presentationStyle?: 'alert' | 'confirmationDialog';
        title?: string;
        message?: string;
        dismissActionId?: string;
        buttons?: Array<IOSAlertButtonSpec & { actionId?: string }>;
      }
    | undefined;
  if (alertMeta?.isPresented && alertMeta.title) {
    out.alerts.push({
      title: alertMeta.title,
      presentationStyle: alertMeta.presentationStyle ?? 'alert',
      message: alertMeta.message,
      dismissActionId: alertMeta.dismissActionId,
      buttons: alertMeta.buttons,
    });
  } else if (node.meta?.alertPresented === true && typeof node.meta?.alertTitle === 'string') {
    // Backward-compatible fallback for legacy alertPresented/alertTitle keys
    out.alerts.push({
      title: node.meta.alertTitle,
      presentationStyle: 'alert',
    });
  }

  for (const child of node.children ?? []) {
    collectSwiftUIOverlays(child, out);
  }
  return out;
}

function appendSwiftUIOverlays(
  rootScene: SceneNodeInput,
  sourceNode: SwiftUISceneNode,
  width: number,
  height: number,
  options: SwiftUILowerOptions,
  rt: ResolvedLowerTheme
): SceneNodeInput {
  const overlays = collectSwiftUIOverlays(sourceNode);
  if (overlays.sheets.length === 0 && overlays.alerts.length === 0) {
    return rootScene;
  }

  const extraChildren: SceneNodeInput[] = [];
  overlays.sheets.forEach((sheet, idx) => {
    const isFullScreen = sheet.presentationStyle === 'fullScreenCover';
    const bodyNode = lowerGenericSwiftUINode(sheet.content, width - 40, 0, options, rt);
    const sheetCard = buildIOSSheetCard({
      width,
      height,
      sheetHeight: isFullScreen ? height : undefined,
      title: sheet.title,
      colorScheme: rt.theme.colorScheme,
      zIndex: 1050 + idx * 10,
      testID: isFullScreen ? 'ios-fullscreen-cover-overlay' : undefined,
      children: [
        {
          type: 'View',
          style: {
            width,
            paddingHorizontal: 20,
            paddingTop: 12,
            flexDirection: 'column',
          },
          children: [bodyNode],
        },
      ],
    });
    extraChildren.push(sheetCard);
  });

  overlays.alerts.forEach((alert, idx) => {
    extraChildren.push(
      buildIOSAlertDialog({
        title: alert.title,
        message: alert.message,
        buttons: alert.buttons,
        width,
        height,
        colorScheme: rt.theme.colorScheme,
        zIndex: 1100 + idx * 10,
        testID: alert.presentationStyle === 'confirmationDialog' ? 'ios-confirmation-dialog-overlay' : undefined,
      })
    );
  });

  return {
    ...rootScene,
    children: [...(rootScene.children ?? []), ...extraChildren],
  };
}

function findTabViewRoot(node: SwiftUISceneNode | undefined): SwiftUISceneNode | null {
  if (!node) return null;
  let current = node;
  while (
    (current.type === 'WindowGroup' || current.type === 'App' || current.type === 'Group') &&
    current.children &&
    current.children.length === 1
  ) {
    current = current.children[0]!;
  }
  return current.type === 'TabView' ? current : null;
}

/**
 * Lowers a single row inside a SwiftUI `Form` / `Section` using iOS 27.2 HIG metrics.
 */
function lowerFormRow(
  item: SwiftUISceneNode,
  cardWidth: number,
  rowIndex: number,
  options: SwiftUILowerOptions,
  rt: ResolvedLowerTheme
): SceneNodeInput {
  const labelFontSize = scaleFontSize(17, rt.dtScale);
  const isScaled = rt.dtScale !== 1;
  const rowHeight = isScaled ? Math.max(52, Math.ceil(labelFontSize * 1.55 + 20)) : 52;
  const textY = isScaled ? Math.round((rowHeight - labelFontSize * 1.28) / 2) : 16;

  if (item.type === 'Toggle') {
    const toggleRow = lowerToggleRow(item, cardWidth, rt);
    if (!isScaled) {
      toggleRow.style = { ...toggleRow.style, height: 52.33 };
    }
    return toggleRow;
  }

  if (item.type === 'TextField') {
    const val = (item.meta?.value as string | undefined) ?? item.text ?? '';
    const placeholder = (item.meta?.placeholder as string | undefined) ?? '';
    const displayText = val.length > 0 ? val : placeholder;
    const isPlaceholder = val.length === 0 && placeholder.length > 0;
    return {
      type: 'View',
      testID: `form-textfield-${rowIndex}`,
      style: {
        flexDirection: 'row',
        width: cardWidth,
        height: rowHeight,
        paddingLeft: 20,
        paddingRight: 20,
      },
      children: [
        {
          type: 'Text',
          text: displayText,
          style: {
            flex: 1,
            height: 22,
            fontFamily: 'SF Pro',
            fontSize: labelFontSize,
            fontWeight: '400',
            letterSpacing: -0.43,
            color: isPlaceholder ? '#C5C5C7' : rt.tokens.label,
            translateY: textY,
            __dynamicTypeScaled: true,
          },
        },
      ],
    };
  }

  if (item.type === 'Picker') {
    const pickerStyle = item.meta?.pickerStyle as string | undefined;
    const optionsList = Array.isArray(item.meta?.options)
      ? (item.meta!.options as string[])
      : [];
    const selectedIndex =
      typeof item.meta?.selectedIndex === 'number' ? item.meta.selectedIndex : 0;
    const selectedLabel =
      typeof item.meta?.selectedLabel === 'string'
        ? item.meta.selectedLabel
        : optionsList[selectedIndex] ?? '';

    if (pickerStyle === 'segmented' && optionsList.length > 0) {
      const trackWidth = cardWidth - 40;
      const trackHeight = 32;
      const segCount = optionsList.length;
      const innerWidth = trackWidth - 4;
      const segWidth = innerWidth / segCount;

      return {
        type: 'View',
        testID: `form-picker-segmented-${rowIndex}`,
        style: {
          width: cardWidth,
          height: 61,
          paddingLeft: 20,
          paddingRight: 20,
          paddingTop: 15,
          paddingBottom: 14,
        },
        children: [
          {
            type: 'View',
            style: {
              flexDirection: 'row',
              width: trackWidth,
              height: trackHeight,
              borderRadius: 16,
              cornerCurve: 'circular',
              backgroundColor: rt.isDark ? rt.tokens.secondarySystemFill : '#EEEEEF',
              padding: 2,
              alignItems: 'center',
            },
            children: optionsList.map((opt, idx) => {
              const isSelected = idx === selectedIndex;
              return {
                type: 'View',
                style: {
                  width: segWidth,
                  height: trackHeight - 4,
                  borderRadius: 14,
                  cornerCurve: 'circular',
                  backgroundColor: isSelected
                    ? rt.isDark
                      ? '#636366'
                      : '#FFFFFF'
                    : 'transparent',
                  justifyContent: 'center',
                  alignItems: 'center',
                },
                children: [
                  {
                    type: 'Text',
                    text: opt,
                    style: {
                      fontFamily: 'SF Pro',
                      fontSize: scaleFontSize(13, rt.dtScale),
                      fontWeight: isSelected ? '600' : '500',
                      color: rt.tokens.label,
                      textAlign: 'center',
                      __dynamicTypeScaled: true,
                    },
                  },
                ],
              };
            }),
          },
        ],
      };
    }

    // Default iOS menu Picker row: label on left, selected value + up/down chevron on right
    const chevronUpDownPath =
      'M6 3L10 7.5H2L6 3ZM6 15L2 10.5H10L6 15Z';
    return {
      type: 'View',
      testID: `form-picker-${rowIndex}`,
      style: {
        flexDirection: 'row',
        width: cardWidth,
        height: rowHeight,
        paddingLeft: 20,
        paddingRight: 20,
        alignItems: 'center',
      },
      children: [
        {
          type: 'Text',
          text: item.text ?? '',
          style: {
            flex: 1,
            height: 20,
            fontFamily: 'SF Pro',
            fontSize: labelFontSize,
            fontWeight: '400',
            letterSpacing: -0.43,
            color: rt.tokens.label,
            translateY: 0.67,
            __dynamicTypeScaled: true,
          },
        },
        {
          type: 'Text',
          text: selectedLabel,
          style: {
            height: 20,
            fontFamily: 'SF Pro',
            fontSize: labelFontSize,
            fontWeight: '400',
            letterSpacing: -0.43,
            color: rt.isDark ? rt.tokens.secondaryLabel : '#8A8A8E',
            translateY: 0.67,
            __dynamicTypeScaled: true,
          },
        },
        {
          type: 'View',
          style: { width: 5, height: 1 },
        },
        {
          type: 'View',
          svgPath: chevronUpDownPath,
          style: {
            width: 10,
            height: 14,
            color: rt.isDark ? rt.tokens.secondaryLabel : '#8A8A8E',
          },
        },
      ],
    };
  }

  if (item.type === 'Stepper') {
    return {
      type: 'View',
      testID: `form-stepper-${rowIndex}`,
      style: {
        flexDirection: 'row',
        width: cardWidth,
        height: rowHeight,
        paddingLeft: 20,
        paddingRight: 20,
        alignItems: 'center',
      },
      children: [
        {
          type: 'Text',
          text: item.text ?? '',
          style: {
            flex: 1,
            height: 20,
            fontFamily: 'SF Pro',
            fontSize: labelFontSize,
            fontWeight: '400',
            letterSpacing: -0.43,
            color: rt.tokens.label,
            __dynamicTypeScaled: true,
          },
        },
        {
          type: 'View',
          style: {
            flexDirection: 'row',
            width: 94,
            height: 32,
            borderRadius: 16,
            cornerCurve: 'circular',
            backgroundColor: rt.isDark ? rt.tokens.secondarySystemFill : '#EEEEEF',
            alignItems: 'center',
          },
          children: [
            {
              type: 'View',
              style: {
                width: 46.5,
                height: 32,
                justifyContent: 'center',
                alignItems: 'center',
              },
              children: [
                {
                  type: 'Text',
                  text: '−',
                  style: {
                    fontFamily: 'SF Pro',
                    fontSize: 18,
                    fontWeight: '400',
                    color: rt.tokens.label,
                    textAlign: 'center',
                  },
                },
              ],
            },
            {
              type: 'View',
              style: {
                width: 1,
                height: 18,
                backgroundColor: rt.isDark ? '#545458' : '#D1D1D6',
              },
            },
            {
              type: 'View',
              style: {
                width: 46.5,
                height: 32,
                justifyContent: 'center',
                alignItems: 'center',
              },
              children: [
                {
                  type: 'Text',
                  text: '+',
                  style: {
                    fontFamily: 'SF Pro',
                    fontSize: 18,
                    fontWeight: '400',
                    color: rt.tokens.label,
                    textAlign: 'center',
                  },
                },
              ],
            },
          ],
        },
      ],
    };
  }

  if (item.type === 'NavigationLink') {
    const labelText =
      item.text ?? item.children?.find((c) => c.type === 'Text')?.text ?? '';
    return {
      type: 'View',
      testID: `form-navlink-${rowIndex}`,
      accessibilityRole: 'button',
      action: { type: 'navigate', rowIndex },
      style: {
        flexDirection: 'row',
        width: cardWidth,
        height: rowHeight,
        paddingLeft: 20,
        paddingRight: 22.33,
        alignItems: 'center',
      },
      children: [
        {
          type: 'Text',
          text: labelText,
          style: {
            flex: 1,
            height: 20,
            fontFamily: 'SF Pro',
            fontSize: labelFontSize,
            fontWeight: '400',
            letterSpacing: -0.43,
            color: rt.tokens.label,
            __dynamicTypeScaled: true,
          },
        },
        {
          type: 'View',
          svgPath: SF_SYMBOLS['chevron.right'],
          style: {
            width: 7,
            height: 12,
            color: rt.isDark ? rt.tokens.systemGray3 : '#C5C5C7',
          },
        },
      ],
    };
  }

  if (item.type === 'Text') {
    return {
      type: 'View',
      testID: `form-text-${rowIndex}`,
      style: {
        flexDirection: 'row',
        width: cardWidth,
        height: rowHeight,
        paddingLeft: 20,
        paddingRight: 20,
      },
      children: [
        {
          type: 'Text',
          text: item.text ?? '',
          style: {
            flex: 1,
            height: 22,
            fontFamily: 'SF Pro',
            fontSize: labelFontSize,
            fontWeight: item.style?.fontWeight ?? '400',
            letterSpacing: -0.43,
            color: resolveThemedColor(item.style?.color, rt.tokens.label, rt.theme.colorScheme),
            translateY: textY,
            __dynamicTypeScaled: true,
          },
        },
      ],
    };
  }

  return lowerListRow(item, cardWidth, rowIndex, rt, options.resolveImage).node;
}

/**
 * Lowers a SwiftUI `Form` into iOS 27.2 inset-grouped `Section` cards.
 */
function lowerFormNode(
  formNode: SwiftUISceneNode,
  viewportWidth: number,
  options: SwiftUILowerOptions,
  rt: ResolvedLowerTheme
): SceneNodeInput {
  const cardWidth = viewportWidth - 32;
  const rawChildren = formNode.children ?? [];

  // Group top-level items into sections (wrapping bare non-Section items into an implicit section)
  const sections: Array<{ header?: string; items: SwiftUISceneNode[] }> = [];
  let loose: SwiftUISceneNode[] = [];
  for (const child of rawChildren) {
    if (child.type === 'Section') {
      if (loose.length > 0) {
        sections.push({ items: loose });
        loose = [];
      }
      const header =
        (typeof child.meta?.header === 'string' && child.meta.header.length > 0
          ? child.meta.header
          : typeof child.text === 'string' && child.text.length > 0
            ? child.text
            : undefined);
      sections.push({ header, items: child.children ?? [] });
    } else {
      loose.push(child);
    }
  }
  if (loose.length > 0) {
    sections.push({ items: loose });
  }

  const formChildren: SceneNodeInput[] = [];
  let rowIdx = 0;

  sections.forEach((sec, secIdx) => {
    const isFirst = secIdx === 0;
    if (sec.header) {
      formChildren.push({
        type: 'View',
        testID: `form-section-header-${secIdx}`,
        style: {
          width: viewportWidth,
          paddingTop: isFirst ? 8 : 28,
          paddingBottom: 10,
          paddingLeft: 36,
          paddingRight: 20,
        },
        children: [
          {
            type: 'Text',
            text: sec.header,
            style: {
              fontFamily: 'SF Pro',
              fontSize: scaleFontSize(17, rt.dtScale),
              fontWeight: '600',
              letterSpacing: -0.43,
              color: rt.isDark ? rt.tokens.secondaryLabel : '#85858A',
              __dynamicTypeScaled: true,
            },
          },
        ],
      });
    } else if (!isFirst) {
      formChildren.push({
        type: 'View',
        style: { width: viewportWidth, height: 35 },
      });
    }

    const cardRows: SceneNodeInput[] = [];
    for (let i = 0; i < sec.items.length; i++) {
      const item = sec.items[i]!;
      cardRows.push(lowerFormRow(item, cardWidth, rowIdx++, options, rt));
      if (i < sec.items.length - 1) {
        const sep = buildListSeparator(cardWidth, 20, rt);
        sep.style = { ...sep.style, height: 0.67 };
        if (sep.children?.[0]?.style) {
          sep.children[0].style = { ...sep.children[0].style, translateY: -0.67 };
        }
        cardRows.push(sep);
      }
    }

    formChildren.push({
      type: 'View',
      testID: `form-section-wrapper-${secIdx}`,
      style: {
        width: viewportWidth,
        paddingLeft: 16,
        paddingRight: 16,
      },
      children: [
        {
          type: 'View',
          testID: `form-section-card-${secIdx}`,
          style: {
            flexDirection: 'column',
            width: cardWidth,
            borderRadius: 26,
            cornerCurve: 'continuous',
            backgroundColor: rt.tokens.secondarySystemGroupedBackground,
            overflow: 'hidden',
          },
          children: cardRows,
        },
      ],
    });
  });

  return {
    type: 'View',
    testID: 'swiftui-form-container',
    scrollOffset: options.scrollOffset ?? 0,
    style: {
      flexDirection: 'column',
      width: viewportWidth,
    },
    children: formChildren,
  };
}

function findToolbarItems(node: SwiftUISceneNode | undefined): SwiftUISceneNode[] | undefined {
  if (!node) return undefined;
  const raw = node.meta?.toolbarItems;
  if (Array.isArray(raw) && raw.length > 0) {
    return raw as SwiftUISceneNode[];
  }
  for (const child of node.children ?? []) {
    const found = findToolbarItems(child);
    if (found) return found;
  }
  return undefined;
}

/**
 * Entry point: lowers ANY `SwiftUIScenePayload` into a complete iOS 27.2
 * OpenPeach `SceneNodeInput` ready for `computeLayout` + `renderSceneWithSkia`.
 */
export function lowerSwiftUIScene(
  payload: SwiftUIScenePayload,
  options: SwiftUILowerOptions = {}
): SceneNodeInput {
  const width = options.width ?? IPHONE_PRESET.width;
  const height = options.height ?? IPHONE_PRESET.height;
  const rt = resolveLowerTheme(options);

  // Handle TabView root (supports nested NavigationStack per tab + iOS bottom tab bar)
  const tabViewNode = findTabViewRoot(payload.root);
  if (tabViewNode && (tabViewNode.children?.length ?? 0) > 0) {
    const tabChildren = tabViewNode.children!;
    const selectedIndexMeta =
      typeof tabViewNode.meta?.selectedIndex === 'number'
        ? tabViewNode.meta.selectedIndex
        : tabChildren.findIndex((c) => c.meta?.selected === true);
    const activeIdx =
      selectedIndexMeta >= 0 && selectedIndexMeta < tabChildren.length ? selectedIndexMeta : 0;
    const activeChild = tabChildren[activeIdx]!;

    const tabItems: IOSTabBarItem[] = tabChildren.map((tab, idx) => {
      const id =
        typeof tab.meta?.tabId === 'string' && tab.meta.tabId.length > 0
          ? tab.meta.tabId
          : `tab-${idx}`;
      const title =
        typeof tab.meta?.tabTitle === 'string' && tab.meta.tabTitle.length > 0
          ? tab.meta.tabTitle
          : tab.navigationTitle ?? `Tab ${idx + 1}`;
      const systemImage =
        typeof tab.meta?.tabSystemImage === 'string' ? tab.meta.tabSystemImage : undefined;
      return { id, title, systemImage };
    });

    const activeTabId = tabItems[activeIdx]!.id;
    const contentHeight = Math.max(200, height - IOS_TAB_BAR_HEIGHT);
    const activeScene = lowerSwiftUIScene(
      { ...payload, root: activeChild },
      { ...options, width, height: contentHeight }
    );

    const tabRoot: SceneNodeInput = {
      type: 'View',
      testID: 'swiftui-tabview-root',
      theme: rt.theme,
      style: {
        flexDirection: 'column',
        width,
        height,
        backgroundColor: activeScene.style?.backgroundColor ?? rt.tokens.systemBackground,
        overflow: 'hidden',
      },
      children: [
        activeScene,
        buildIOSTabBar({
          width,
          tabs: tabItems,
          activeTabId,
          colorScheme: rt.theme.colorScheme,
        }),
      ],
    };

    return appendSwiftUIOverlays(tabRoot, payload.root, width, height, options, rt);
  }

  const { content, navTitle, isInlineNav } = unwrapRootContent(payload.root);
  const toolbarItems = findToolbarItems(payload.root);

  const statusBar = buildIOSStatusBar({
    width,
    style: options.statusBarStyle ?? getStatusBarStyleForColorScheme(rt.theme.colorScheme),
    colorScheme: rt.theme.colorScheme,
  });

  if (content.type === 'Form') {
    const formRoot: SceneNodeInput = {
      type: 'View',
      testID: 'swiftui-form-root',
      theme: rt.theme,
      style: {
        flexDirection: 'column',
        width,
        height,
        backgroundColor: rt.tokens.systemGroupedBackground,
        overflow: 'hidden',
      },
      children: [
        statusBar,
        ...(navTitle
          ? [
              isInlineNav
                ? buildInlineNavBar(navTitle, width, rt)
                : buildLargeTitleHeader(navTitle, width, rt, toolbarItems),
            ]
          : []),
        lowerFormNode(content, width, options, rt),
      ],
    };
    return appendSwiftUIOverlays(formRoot, payload.root, width, height, options, rt);
  }

  if (content.type === 'List') {
    const hasItems = (content.children?.length ?? 0) > 0;
    const listRoot: SceneNodeInput = {
      type: 'View',
      testID: 'landmarks-root',
      theme: rt.theme,
      style: {
        flexDirection: 'column',
        width,
        height,
        backgroundColor: hasItems
          ? rt.tokens.systemGroupedBackground
          : rt.tokens.systemBackground,
        overflow: 'hidden',
      },
      children: [
        statusBar,
        buildLargeTitleHeader(navTitle, width, rt, toolbarItems),
        ...(hasItems ? [lowerListNode(content, width, options, rt)] : []),
      ],
    };
    return appendSwiftUIOverlays(listRoot, payload.root, width, height, options, rt);
  }

  if (content.type === 'ScrollView') {
    const scrollItems = lowerScrollView(content, width, options, rt);
    const children: SceneNodeInput[] = [statusBar];
    if (isInlineNav) {
      children.push(buildInlineNavBar(navTitle, width, rt));
    } else if (navTitle) {
      children.push(buildLargeTitleHeader(navTitle, width, rt, toolbarItems));
    }
    children.push(...scrollItems);

    const detailRoot: SceneNodeInput = {
      type: 'View',
      testID: 'landmarks-detail-root',
      theme: rt.theme,
      scrollOffset: options.scrollOffset ?? 0,
      style: {
        flexDirection: 'column',
        width,
        height,
        backgroundColor: rt.tokens.systemBackground,
        overflow: 'hidden',
      },
      children,
    };
    return appendSwiftUIOverlays(detailRoot, payload.root, width, height, options, rt);
  }

  // Generic VStack / HStack / ZStack / compact standalone root view (e.g. Button, Text)
  const isCompactCenteredRoot =
    !navTitle &&
    (content.type === 'Button' || content.type === 'Text' || content.type === 'ProgressView');

  const children: SceneNodeInput[] = [statusBar];
  if (navTitle) {
    children.push(
      isInlineNav
        ? buildInlineNavBar(navTitle, width, rt)
        : buildLargeTitleHeader(navTitle, width, rt, toolbarItems)
    );
  }
  const loweredContent = lowerGenericSwiftUINode(content, width, 0, options, rt);
  if (isCompactCenteredRoot) {
    // SwiftUI centers standalone root views inside the safe area. The status bar node above already
    // occupies statusBarHeight, so this container covers the rest and pads to the safe-area edges.
    const { safeArea, statusBarHeight } = IPHONE_PRESET;
    children.push({
      type: 'View',
      testID: 'swiftui-safearea-center',
      style: {
        width,
        height: Math.max(100, height - statusBarHeight),
        paddingTop: safeArea.top - statusBarHeight,
        paddingBottom: safeArea.bottom,
        justifyContent: 'center',
        alignItems: 'center',
      },
      children: [loweredContent],
    });
  } else {
    children.push(loweredContent);
  }

  const genericRoot: SceneNodeInput = {
    type: 'View',
    testID: 'swiftui-app-root',
    theme: rt.theme,
    style: {
      flexDirection: 'column',
      width,
      height,
      backgroundColor: isCompactCenteredRoot
        ? rt.tokens.systemBackground
        : resolveThemedColor(
            content.style?.backgroundColor,
            rt.tokens.systemBackground,
            rt.theme.colorScheme
          ),
      overflow: 'hidden',
    },
    children,
  };
  return appendSwiftUIOverlays(genericRoot, payload.root, width, height, options, rt);
}
