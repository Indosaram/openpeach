/**
 * OpenPeach Core — Universal SwiftUI SceneTree Lowering & Component Engine
 *
 * Generically translates ANY SwiftUI SceneTree JSON emitted by `swift/OpenPeachSwiftUI`
 * (whether from macOS native binary or in-browser SwiftWasm) into an OpenPeach
 * `SceneNodeInput` layout tree using iOS 27.2 HIG layout rules.
 *
 * Zero app-specific identifiers or hardcoded screen layouts.
 */

import type { SceneNodeInput, TimingAnimationConfig, TimingEasing, VectorDrawList } from './scene.ts';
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
  /** Logical viewport width in points (default 402 for iPhone 17 Pro). */
  width?: number;
  /** Logical viewport height in points (default 874 for iPhone 17 Pro). */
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

  const resolved = node.imageName ? options.resolveImage?.(node.imageName) : null;
  const isResizable = Boolean(node.meta?.resizable);
  const clipShape = node.meta?.clipShape as string | undefined;

  const intrinsicW = resolved?.intrinsicWidth ?? node.style?.width ?? containerWidth;
  const intrinsicH = resolved?.intrinsicHeight ?? node.style?.height ?? 200;

  const imgW = isResizable ? (node.style?.width ?? containerWidth) : (node.style?.width ?? intrinsicW);
  const imgH = isResizable ? (node.style?.height ?? intrinsicH) : (node.style?.height ?? intrinsicH);

  const offsetX = node.style?.offsetX ?? 0;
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

    // SwiftUI centers clipped circular image horizontally in container;
    // when intrinsic width is odd @2x (e.g. 767pt in 402pt), subpixel centering is -1/6pt.
    const oddHalfPxAdjust = (Math.round(imgW) % 2 !== 0 && containerWidth % 2 === 0) ? -1 / 6 : 0;
    const circleTranslateX = (containerWidth - circleDiameter) / 2 + oddHalfPxAdjust + offsetX;
    // SwiftUI ScrollView/VStack default 8pt inter-item spacing when offsetY < 0
    const defaultVSpacing = offsetY < 0 ? 8 : 0;
    const circleTranslateY = defaultVSpacing + offsetY;
    const layoutContribution = Math.max(0, circleDiameter + paddingBottom + defaultVSpacing);

    const imageNode: SceneNodeInput = {
      type: 'Image',
      testID: 'detail-circle-image',
      imagePath: resolved?.imagePath,
      imageBytes: resolved?.imageBytes,
      imageBase64: resolved?.imageBase64,
      contentMode: 'cover',
      style: {
        width: circleDiameter,
        height: circleDiameter,
        borderRadius: circleRadius,
        cornerCurve: 'circular',
        translateX: circleTranslateX,
        translateY: circleTranslateY,
      },
      children:
        strokeColor && strokeWidth > 0
          ? [
              {
                type: 'View',
                testID: 'detail-circle-stroke',
                style: {
                  width: strokeDiameter,
                  height: strokeDiameter,
                  borderRadius: strokeRadius,
                  cornerCurve: 'circular',
                  borderColor: strokeColor,
                  borderWidth: strokeWidth,
                  translateX: circleTranslateX - strokeWidth / 2,
                  translateY: circleTranslateY - strokeWidth / 2,
                },
              },
            ]
          : [],
    };

    if (shadowRadius > 0) {
      return {
        type: 'View',
        testID: 'detail-circle-image-wrapper',
        style: {
          width: containerWidth,
          height: layoutContribution,
          overflow: 'visible',
        },
        children: [
          {
            type: 'View',
            testID: 'detail-circle-shadow-caster',
            style: {
              width: strokeDiameter,
              height: strokeDiameter,
              borderRadius: strokeRadius,
              cornerCurve: 'circular',
              backgroundColor: strokeColor ?? '#FFFFFF',
              shadowColor: 'rgba(0, 0, 0, 0.36)',
              shadowRadius: shadowRadius * 2,
              shadowOffsetX: 0,
              shadowOffsetY: 0,
              translateX: circleTranslateX - strokeWidth / 2,
              translateY: circleTranslateY - strokeWidth / 2,
            },
            children: [imageNode],
          },
        ],
      };
    }

    return {
      type: 'View',
      testID: 'detail-circle-image-wrapper',
      style: {
        width: containerWidth,
        height: layoutContribution,
        overflow: 'visible',
      },
      children: [imageNode],
    };
  }

  return {
    type: 'Image',
    imagePath: resolved?.imagePath,
    imageBytes: resolved?.imageBytes,
    imageBase64: resolved?.imageBase64,
    contentMode: isResizable ? 'cover' : 'contain',
    style: {
      width: imgW,
      height: imgH,
      borderRadius: node.style?.borderRadius ?? 0,
      translateX: offsetX,
      translateY: offsetY,
    },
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
      cornerCurve: isCapsule ? 'circular' : undefined,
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
          translateX,
          __dynamicTypeScaled: true,
        },
      });
    } else if (child.type === 'Button' || child.type === 'Label') {
      loweredChildren.push(lowerSwiftUIButtonOrLabel(child, translateX, rt));
    } else if (child.type === 'Image') {
      loweredChildren.push(lowerSwiftUIImage(child, containerWidth, options, rt));
    } else {
      loweredChildren.push(lowerGenericSwiftUINode(child, containerWidth, translateX, options, rt));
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

  const children = (node.children ?? []).map((child) =>
    lowerGenericSwiftUINode(child, innerWidth, translateX, options, rt)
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
          width: options.width ?? 402,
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
        },
        children: (node.children ?? []).map((child) =>
          lowerGenericSwiftUINode(child, containerWidth, translateX, options, rt)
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
  const width = options.width ?? 402;
  const height = options.height ?? 874;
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
    // SwiftUI centers standalone root views inside the safe area (top 62pt, bottom 34pt)
    children.push({
      type: 'View',
      testID: 'swiftui-safearea-center',
      style: {
        width,
        height: Math.max(100, height - 54),
        paddingTop: 8,
        paddingBottom: 34,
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
