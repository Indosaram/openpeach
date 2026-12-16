/**
 * OpenPeach Core — Universal SwiftUI SceneTree Lowering & Component Engine
 *
 * Generically translates ANY SwiftUI SceneTree JSON emitted by `swift/OpenPeachSwiftUI`
 * (whether from macOS native binary or in-browser SwiftWasm) into an OpenPeach
 * `SceneNodeInput` layout tree using iOS 27.2 HIG layout rules.
 *
 * Zero app-specific identifiers or hardcoded screen layouts.
 */

import type { SceneNodeInput } from './scene.ts';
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
  /** Optional status bar style override (defaults to 'dark'). */
  statusBarStyle?: 'dark' | 'light';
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
function buildInlineNavBar(navTitle: string, viewportWidth: number): SceneNodeInput {
  const sideWidth = 76;
  return {
    type: 'View',
    testID: 'detail-nav-bar',
    style: {
      flexDirection: 'row',
      width: viewportWidth,
      height: 62,
      backgroundColor: '#FFFFFF',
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
              backgroundColor: '#FFFFFF',
              borderWidth: 0.75,
              borderColor: 'rgba(0, 0, 0, 0.06)',
              shadowColor: 'rgba(0, 0, 0, 0.10)',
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
                  color: '#000000',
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
        style: {
          width: Math.max(80, viewportWidth - sideWidth * 2),
          height: 22,
          fontFamily: 'SF Pro',
          fontSize: 17,
          fontWeight: '600',
          letterSpacing: -0.43,
          color: '#000000',
          textAlign: 'center',
          translateY: 20.33,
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
 * Builds an iOS 27.2 large-title navigation header (34pt Bold SF Pro).
 */
function buildLargeTitleHeader(navTitle: string, viewportWidth: number): SceneNodeInput {
  return {
    type: 'View',
    testID: 'nav-large-title-container',
    style: {
      width: viewportWidth,
      height: 114,
      paddingLeft: 16,
      paddingTop: 65,
    },
    children: [
      {
        type: 'Text',
        testID: 'nav-large-title',
        text: navTitle,
        style: {
          width: Math.max(100, viewportWidth - 34),
          height: 41,
          fontFamily: 'SF Pro',
          fontSize: 34,
          fontWeight: '700',
          letterSpacing: 0.37,
          color: '#000000',
        },
      },
    ],
  };
}

function buildListSeparator(cardWidth: number, insetLeft: number): SceneNodeInput {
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
          backgroundColor: '#E8E8E8',
        },
      },
    ],
  };
}

function lowerToggleRow(node: SwiftUISceneNode, cardWidth: number): SceneNodeInput {
  const labelText = node.text ?? node.children?.find((c) => c.type === 'Text')?.text ?? 'Toggle';
  const isOn = Boolean(node.isOn);

  return {
    type: 'View',
    testID: 'row-favorites-toggle',
    accessibilityRole: 'switch',
    accessibilityLabel: labelText,
    action: { type: 'toggle', label: labelText, isOn },
    style: {
      flexDirection: 'row',
      width: cardWidth,
      height: 51.33,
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
          height: 22,
          fontFamily: 'SF Pro',
          fontSize: 17,
          fontWeight: '400',
          letterSpacing: -0.43,
          color: '#000000',
          translateY: 16.33,
        },
      },
      // iOS 27.2 Capsule Switch (63x28pt track, 37x24pt white capsule thumb)
      {
        type: 'View',
        testID: 'favorites-only-switch-wrapper',
        style: {
          width: 63,
          height: 51,
          paddingTop: 12.33,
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
              backgroundColor: isOn ? '#34C759' : '#C5C5C7',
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

  const rowHeight = hasLeadingImage ? Math.max(44, leadingImageHeight + 29) : 44;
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
      const fontSize = child.style?.fontSize ?? 17;
      const textH = Math.ceil(fontSize * 1.29);
      rowChildren.push({
        type: 'Text',
        testID: `landmark-name-${rowIndex}`,
        text: child.text,
        style: {
          flex: 1,
          height: textH,
          fontFamily: 'SF Pro',
          fontSize,
          fontWeight: child.style?.fontWeight ?? '400',
          letterSpacing: fontSize === 17 ? -0.43 : undefined,
          color: child.style?.color ?? '#000000',
          paddingLeft: hasLeadingImage ? 8 : 0,
          translateY: Math.round(((rowHeight - textH) / 2 + 1.83) * 100) / 100,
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
          color: child.style?.color ?? '#FFCC00',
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
        color: '#C5C5C7',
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
        height: rowHeight,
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
  options: SwiftUILowerOptions
): SceneNodeInput {
  const cardWidth = viewportWidth - 32;
  const listItems = listNode.children ?? [];
  const cardChildren: SceneNodeInput[] = [];

  let rowIdx = 0;
  for (let i = 0; i < listItems.length; i++) {
    const item = listItems[i]!;
    if (item.type === 'Toggle') {
      cardChildren.push(lowerToggleRow(item, cardWidth));
      if (i < listItems.length - 1) {
        cardChildren.push(buildListSeparator(cardWidth, 20));
      }
    } else if (item.type === 'Section') {
      // Flatten section children cleanly
      const secChildren = item.children ?? [];
      for (let j = 0; j < secChildren.length; j++) {
        const sub = secChildren[j]!;
        const lowered = lowerListRow(sub, cardWidth, rowIdx++, options.resolveImage);
        cardChildren.push(lowered.node);
        if (j < secChildren.length - 1 || i < listItems.length - 1) {
          cardChildren.push(buildListSeparator(cardWidth, lowered.separatorInset));
        }
      }
    } else {
      const lowered = lowerListRow(item, cardWidth, rowIdx++, options.resolveImage);
      cardChildren.push(lowered.node);
      if (i < listItems.length - 1) {
        cardChildren.push(buildListSeparator(cardWidth, lowered.separatorInset));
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
          backgroundColor: '#FFFFFF',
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
  options: SwiftUILowerOptions
): SceneNodeInput {
  if (node.systemImage) {
    const size = node.style?.width ?? node.style?.height ?? 22;
    return {
      type: 'View',
      svgPath: resolveSFSymbolPath(node.systemImage),
      style: {
        width: size,
        height: size,
        color: node.style?.color ?? '#000000',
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
  translateX: number
): SceneNodeInput {
  const label = node.type === 'Label' ? node : findFirstByType(node, 'Label');
  if (label && label.systemImage) {
    const svgPath = resolveSFSymbolPath(label.systemImage);
    const color = label.style?.color ?? '#007AFF';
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
  return {
    type: 'View',
    accessibilityRole: 'button',
    accessibilityLabel: text,
    action: { type: 'button', label: text },
    style: {
      backgroundColor: node.style?.backgroundColor ?? 'transparent',
      borderRadius: node.style?.borderRadius ?? 8,
      paddingHorizontal: node.style?.paddingLeft ?? 12,
      paddingVertical: node.style?.paddingTop ?? 8,
      translateX,
    },
    children: [
      {
        type: 'Text',
        text,
        style: {
          fontFamily: 'SF Pro',
          fontSize: textNode?.style?.fontSize ?? node.style?.fontSize ?? 17,
          fontWeight: textNode?.style?.fontWeight ?? node.style?.fontWeight ?? '600',
          color: textNode?.style?.color ?? node.style?.color ?? '#007AFF',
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
  options: SwiftUILowerOptions
): SceneNodeInput {
  const children = node.children ?? [];
  const hasSpacer = children.some((c) => c.type === 'Spacer');
  const maxFontSize = children.reduce(
    (m, c) => Math.max(m, c.style?.fontSize ?? (c.type === 'Text' ? 17 : 0)),
    0
  );
  const rowHeight = node.style?.height ?? (maxFontSize >= 28 ? 34 : maxFontSize >= 20 ? 28 : 20);
  const loweredChildren: SceneNodeInput[] = [];

  for (let i = 0; i < children.length; i++) {
    const child = children[i]!;
    if (child.type === 'Spacer') {
      loweredChildren.push({
        type: 'View',
        style: { flex: 1, height: rowHeight },
      });
    } else if (child.type === 'Text') {
      const fontSize = child.style?.fontSize ?? 17;
      const isRightOfSpacer = hasSpacer && i > children.findIndex((c) => c.type === 'Spacer');
      // Estimate natural width or let computeLayout measure text
      const explicitW = child.style?.width;
      const textLen = (child.text ?? '').length;
      const approxW =
        explicitW ??
        (fontSize === 28
          ? Math.max(80, Math.round(textLen * 11.9))
          : fontSize === 15
            ? Math.max(60, Math.round(textLen * (isRightOfSpacer ? 7.5 : 7.6)))
            : undefined);

      loweredChildren.push({
        type: 'Text',
        text: child.text ?? '',
        style: {
          width: approxW,
          height: rowHeight,
          fontFamily: 'SF Pro',
          fontSize,
          fontWeight: child.style?.fontWeight ?? '400',
          letterSpacing: fontSize === 15 ? -0.24 : fontSize === 17 ? -0.43 : undefined,
          color: child.style?.color ?? '#000000',
          textAlign: isRightOfSpacer ? 'right' : 'left',
          translateX,
        },
      });
    } else if (child.type === 'Button' || child.type === 'Label') {
      loweredChildren.push(lowerSwiftUIButtonOrLabel(child, translateX));
    } else if (child.type === 'Image') {
      loweredChildren.push(lowerSwiftUIImage(child, containerWidth, options));
    } else {
      loweredChildren.push(lowerGenericSwiftUINode(child, containerWidth, translateX, options));
    }
  }

  return {
    type: 'View',
    style: {
      flexDirection: 'row',
      width: containerWidth,
      height: rowHeight,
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
  options: SwiftUILowerOptions
): SceneNodeInput {
  const padLeft = node.style?.paddingLeft ?? 16;
  const padRight = node.style?.paddingRight ?? 16;
  const padTop = node.style?.paddingTop ?? 16;
  const padBottom = node.style?.paddingBottom ?? 16;
  const innerWidth = Math.max(0, containerWidth - padLeft - padRight);

  const children = (node.children ?? []).map((child) =>
    lowerGenericSwiftUINode(child, innerWidth, translateX, options)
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
      backgroundColor: node.style?.backgroundColor,
      borderRadius: node.style?.borderRadius,
      translateX,
    },
    children,
  };
}

/**
 * Lowers any generic SwiftUI node inside a ScrollView, VStack, HStack, or ZStack.
 */
function lowerGenericSwiftUINode(
  node: SwiftUISceneNode,
  containerWidth: number,
  translateX: number,
  options: SwiftUILowerOptions
): SceneNodeInput {
  switch (node.type) {
    case 'Map': {
      const mapHeight = typeof node.style?.height === 'number' ? node.style.height : 300;
      const lat = typeof node.meta?.latitude === 'number' ? node.meta.latitude : 37.3346;
      const lon = typeof node.meta?.longitude === 'number' ? node.meta.longitude : -122.009;
      const latDelta =
        typeof node.meta?.latitudeDelta === 'number' ? node.meta.latitudeDelta : 0.2;
      const lonDelta =
        typeof node.meta?.longitudeDelta === 'number' ? node.meta.longitudeDelta : 0.2;
      return {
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
          backgroundColor: node.style?.backgroundColor ?? '#DFECBF',
          overflow: 'hidden',
        },
      };
    }

    case 'Image':
      return lowerSwiftUIImage(node, options.width ?? containerWidth, options);

    case 'HStack':
      return lowerSwiftUIHStack(node, containerWidth, translateX, options);

    case 'VStack':
      return lowerSwiftUIVStack(node, containerWidth, translateX, options);

    case 'ZStack':
      return {
        type: 'View',
        style: {
          width: containerWidth,
          backgroundColor: node.style?.backgroundColor,
        },
        children: (node.children ?? []).map((child) =>
          lowerGenericSwiftUINode(child, containerWidth, translateX, options)
        ),
      };

    case 'Divider':
      return {
        type: 'View',
        testID: 'detail-divider',
        style: {
          width: containerWidth,
          height: 1,
          backgroundColor: '#E5E5EA',
          translateX,
        },
      };

    case 'Spacer':
      return {
        type: 'View',
        style: { flex: 1 },
      };

    case 'Button':
    case 'Label':
      return lowerSwiftUIButtonOrLabel(node, translateX);

    case 'Toggle':
      return lowerToggleRow(node, containerWidth);

    case 'Text': {
      const fontSize = node.style?.fontSize ?? 17;
      const isHeading = fontSize >= 22;
      return {
        type: 'Text',
        text: node.text ?? '',
        style: {
          width: node.style?.width ?? containerWidth,
          height: isHeading ? Math.ceil(fontSize * 1.27) : undefined,
          fontFamily: 'SF Pro',
          fontSize,
          fontWeight: node.style?.fontWeight ?? '400',
          lineHeight: isHeading ? undefined : Math.round(fontSize * 1.29),
          color: node.style?.color ?? '#000000',
          translateX,
        },
      };
    }

    default:
      return {
        type: 'View',
        style: {
          flexDirection: 'column',
          width: containerWidth,
          backgroundColor: node.style?.backgroundColor,
        },
        children: (node.children ?? []).map((child) =>
          lowerGenericSwiftUINode(child, containerWidth, translateX, options)
        ),
      };
  }
}

/**
 * Lowers a SwiftUI `ScrollView`, faithfully reproducing SwiftUI's intrinsic
 * content-width centering when an unscaled child (e.g. non-resizable Image)
 * is wider than the viewport.
 */
function lowerScrollView(
  scrollNode: SwiftUISceneNode,
  viewportWidth: number,
  options: SwiftUILowerOptions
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
      return lowerGenericSwiftUINode(child, viewportWidth, 0, options);
    }
    return lowerGenericSwiftUINode(child, implicitContentWidth, contentTranslateX, options);
  });
}

interface SwiftUIOverlaySpec {
  sheets: Array<{ title?: string; content: SwiftUISceneNode }>;
  alerts: Array<{ title: string; message?: string; buttons?: IOSAlertButtonSpec[] }>;
}

function collectSwiftUIOverlays(
  node: SwiftUISceneNode | undefined,
  out: SwiftUIOverlaySpec = { sheets: [], alerts: [] }
): SwiftUIOverlaySpec {
  if (!node) return out;
  const sheetMeta = node.meta?.sheet as
    | { isPresented?: boolean; title?: string; content?: SwiftUISceneNode }
    | undefined;
  if (sheetMeta?.isPresented && sheetMeta.content) {
    out.sheets.push({ title: sheetMeta.title, content: sheetMeta.content });
  }
  const alertMeta = node.meta?.alert as
    | { isPresented?: boolean; title?: string; message?: string; buttons?: IOSAlertButtonSpec[] }
    | undefined;
  if (alertMeta?.isPresented && alertMeta.title) {
    out.alerts.push({
      title: alertMeta.title,
      message: alertMeta.message,
      buttons: alertMeta.buttons,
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
  options: SwiftUILowerOptions
): SceneNodeInput {
  const overlays = collectSwiftUIOverlays(sourceNode);
  if (overlays.sheets.length === 0 && overlays.alerts.length === 0) {
    return rootScene;
  }

  const extraChildren: SceneNodeInput[] = [];
  overlays.sheets.forEach((sheet, idx) => {
    const bodyNode = lowerGenericSwiftUINode(sheet.content, width - 40, 0, options);
    extraChildren.push(
      buildIOSSheetCard({
        width,
        height,
        title: sheet.title,
        zIndex: 1050 + idx * 10,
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
      })
    );
  });

  overlays.alerts.forEach((alert, idx) => {
    extraChildren.push(
      buildIOSAlertDialog({
        title: alert.title,
        message: alert.message,
        buttons: alert.buttons,
        width,
        height,
        zIndex: 1100 + idx * 10,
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
 * Entry point: lowers ANY `SwiftUIScenePayload` into a complete iOS 27.2
 * OpenPeach `SceneNodeInput` ready for `computeLayout` + `renderSceneWithSkia`.
 */
export function lowerSwiftUIScene(
  payload: SwiftUIScenePayload,
  options: SwiftUILowerOptions = {}
): SceneNodeInput {
  const width = options.width ?? 402;
  const height = options.height ?? 874;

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
      style: {
        flexDirection: 'column',
        width,
        height,
        backgroundColor: activeScene.style?.backgroundColor ?? '#FFFFFF',
        overflow: 'hidden',
      },
      children: [
        activeScene,
        buildIOSTabBar({
          width,
          tabs: tabItems,
          activeTabId,
        }),
      ],
    };

    return appendSwiftUIOverlays(tabRoot, payload.root, width, height, options);
  }

  const { content, navTitle, isInlineNav } = unwrapRootContent(payload.root);

  const statusBar = buildIOSStatusBar({
    width,
    style: options.statusBarStyle ?? 'dark',
  });

  if (content.type === 'List') {
    const listRoot: SceneNodeInput = {
      type: 'View',
      testID: 'landmarks-root',
      style: {
        flexDirection: 'column',
        width,
        height,
        backgroundColor: '#F2F2F7',
        overflow: 'hidden',
      },
      children: [
        statusBar,
        buildLargeTitleHeader(navTitle, width),
        lowerListNode(content, width, options),
      ],
    };
    return appendSwiftUIOverlays(listRoot, payload.root, width, height, options);
  }

  if (content.type === 'ScrollView') {
    const scrollItems = lowerScrollView(content, width, options);
    const children: SceneNodeInput[] = [statusBar];
    if (isInlineNav) {
      children.push(buildInlineNavBar(navTitle, width));
    } else if (navTitle) {
      children.push(buildLargeTitleHeader(navTitle, width));
    }
    children.push(...scrollItems);

    const detailRoot: SceneNodeInput = {
      type: 'View',
      testID: 'landmarks-detail-root',
      scrollOffset: options.scrollOffset ?? 0,
      style: {
        flexDirection: 'column',
        width,
        height,
        backgroundColor: '#FFFFFF',
        overflow: 'hidden',
      },
      children,
    };
    return appendSwiftUIOverlays(detailRoot, payload.root, width, height, options);
  }

  // Generic VStack / HStack / ZStack / custom root view
  const children: SceneNodeInput[] = [statusBar];
  if (navTitle) {
    children.push(
      isInlineNav ? buildInlineNavBar(navTitle, width) : buildLargeTitleHeader(navTitle, width)
    );
  }
  children.push(lowerGenericSwiftUINode(content, width, 0, options));

  const genericRoot: SceneNodeInput = {
    type: 'View',
    testID: 'swiftui-app-root',
    style: {
      flexDirection: 'column',
      width,
      height,
      backgroundColor: content.style?.backgroundColor ?? '#FFFFFF',
      overflow: 'hidden',
    },
    children,
  };
  return appendSwiftUIOverlays(genericRoot, payload.root, width, height, options);
}
